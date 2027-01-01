// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isBuyTradeMissingFee,
  persistTradeApply,
  previewTradeApply,
} from '../../src/lib/tradeApply.js'
import { buildTradeLogEntries } from '../../src/lib/tradeParseUtils.js'
import { createReportStorage } from '../support/dailyReportStorage.mjs'
import { arbitrateHoldingsBootstrap } from '../../src/lib/holdingsSync.js'
import {
  isSeedFallbackHoldings,
  markSeedFallbackHoldings,
  SEED_FALLBACK_FLAG,
} from '../../src/lib/portfolioUtils.js'

function installLocalStorageMap(initialEntries = []) {
  const storage = new Map(
    initialEntries.map(([key, value]) => [String(key), value == null ? value : String(value)])
  )
  window.localStorage.getItem.mockReset()
  window.localStorage.setItem.mockReset()
  window.localStorage.removeItem.mockReset()
  window.localStorage.clear.mockReset()
  window.localStorage.getItem.mockImplementation((key) =>
    storage.has(String(key)) ? storage.get(String(key)) : null
  )
  window.localStorage.setItem.mockImplementation((key, value) => {
    storage.set(String(key), String(value))
  })
  window.localStorage.removeItem.mockImplementation((key) => {
    storage.delete(String(key))
  })
  window.localStorage.clear.mockImplementation(() => {
    storage.clear()
  })
  return storage
}

function buildQuotaExceededError() {
  const err = new Error('The quota has been exceeded.')
  err.name = 'QuotaExceededError'
  return err
}

describe('lib/tradeApply', () => {
  beforeEach(() => {
    installLocalStorageMap()
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
  })

  it('previews holdings quantity changes before apply', () => {
    const preview = previewTradeApply({
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }],
      trades: [{ code: '2330', name: '台積電', action: '買進', qty: 5, price: 960 }],
    })

    expect(preview.changes[0]).toMatchObject({
      code: '2330',
      beforeQty: 10,
      afterQty: 15,
    })
  })

  it('filters zero or invalid qty and price out of the applicable preview trades', () => {
    const preview = previewTradeApply({
      holdings: [],
      trades: [
        { code: '2330', name: '台積電', action: '買進', qty: 100, price: 950 },
        { code: '2454', name: '聯發科', action: '買進', qty: 0, price: 1200 },
        { code: '2317', name: '鴻海', action: '買進', qty: 100, price: 0 },
      ],
    })

    expect(preview.trades).toEqual([
      expect.objectContaining({ code: '2330', qty: 100, price: 950 }),
    ])
    expect(preview.changes).toHaveLength(1)
    expect(preview.changes[0]).toMatchObject({ code: '2330', afterQty: 100 })
  })

  // Audit Phase 3A R3 (Codex R2 P1) — corrupted existing holding with
  // `qty: true` / `value: true` previously showed `beforeQty: 1` /
  // `beforeValue: 1` in trade preview via `Number(true) === 1`. Now
  // strict coercion collapses booleans to 0 so the preview reflects
  // honest missing-data, not fabricated "1 share / $1 value".
  it('does not fabricate beforeQty:1 / beforeValue:1 from corrupted holding (Phase 3A R3)', () => {
    const preview = previewTradeApply({
      holdings: [{ code: '2330', name: '台積電', qty: true, cost: 900, price: 950, value: true }],
      trades: [{ code: '2330', name: '台積電', action: '買進', qty: 5, price: 960 }],
    })

    // Corrupt qty (`true`) collapses to 0 → the before side is treated as an EMPTY position, whose value
    // is a genuine $0 (not a fabricated "1 share / $1"). Phase-3A intent preserved. (A HELD position whose
    // *price* is missing — qty>0, value null — is the separate "市值 —" case, covered below.)
    expect(preview.changes[0]).toMatchObject({
      code: '2330',
      beforeQty: 0,
      beforeValue: 0,
    })
  })

  // ROOT-A (Codex R2 P1): the preview must distinguish an EMPTY side (qty 0 → 市值 0) from a HELD position
  // whose price is unresolvable (qty>0, value null → 市值 —). Conflating them showed a new buy's before /
  // a sold-out after as 市值 — instead of 市值 0.
  it('a brand-new buy shows beforeValue 0 (empty position), not null', () => {
    const preview = previewTradeApply({
      holdings: [],
      trades: [{ code: '2330', name: '台積電', action: '買進', qty: 100, price: 950 }],
    })
    expect(preview.changes[0]).toMatchObject({ code: '2330', beforeQty: 0, beforeValue: 0 })
  })

  it('selling a position to 0 shows afterValue 0 (cleared position), not null', () => {
    const preview = previewTradeApply({
      holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 900, price: 950, value: 95000 }],
      trades: [{ code: '2330', name: '台積電', action: '賣出', qty: 100, price: 960 }],
    })
    expect(preview.changes[0]).toMatchObject({ code: '2330', afterQty: 0, afterValue: 0 })
  })

  it('a held position with an unresolvable price keeps beforeValue null (→ 市值 —), not 0', () => {
    const preview = previewTradeApply({
      holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 900 }], // no resolvable price/value
      trades: [{ code: '2330', name: '台積電', action: '買進', qty: 50, price: 960 }],
      marketQuotes: null,
    })
    const change = preview.changes.find((c) => c.code === '2330')
    expect(change.beforeQty).toBe(100)
    expect(change.beforeValue).toBeNull()
  })

  it('blocks sell orders that exceed current holdings in preview', () => {
    const preview = previewTradeApply({
      holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 900, price: 950, value: 95000 }],
      trades: [{ code: '2330', name: '台積電', action: 'sell', qty: 120, price: 960 }],
    })

    expect(preview.trades[0]).toMatchObject({ action: '賣出', qty: 120 })
    expect(preview.warnings).toEqual([
      expect.objectContaining({
        type: 'sell-overshoot',
        code: '2330',
        requestedQty: 120,
        availableQty: 100,
      }),
    ])
    expect(preview.blockReasons[0]).toContain('賣出 120 股，但目前持有 100 股')
  })

  it('sorts preview/apply by trade date and stable source order before overshoot checks', () => {
    const buy = {
      sourceRowId: 'buy-row',
      sourceIndex: 0,
      date: '2026/07/17',
      code: '2330',
      name: '台積電',
      action: '買進',
      qty: 100,
      price: 950,
    }
    const sell = {
      sourceRowId: 'sell-row',
      sourceIndex: 1,
      date: '2026/07/18',
      code: '2330',
      name: '台積電',
      action: '賣出',
      qty: 40,
      price: 960,
    }

    const chronological = previewTradeApply({ holdings: [], trades: [buy, sell] })
    const reversed = previewTradeApply({ holdings: [], trades: [sell, buy] })

    expect(reversed.blockReasons).toEqual([])
    expect(reversed.trades.map((trade) => trade.sourceRowId)).toEqual(['buy-row', 'sell-row'])
    expect(reversed.after).toEqual(chronological.after)
    expect(reversed.changes).toEqual(chronological.changes)
  })

  it('rejects sell-overshoot apply before holdings, log, storage, or audit side effects', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    await expect(
      persistTradeApply({
        portfolioId: 'me',
        holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 900, price: 950, value: 95000 }],
        tradeLog: [],
        setHoldings,
        setTradeLog,
        trades: [{ code: '2330', name: '台積電', action: '賣出', qty: 120, price: 960 }],
        tradeDate: '2026-06-13',
        now: new Date('2026-06-13T04:00:00.000Z'),
        disclaimerAckedAt: '2026-06-13T00:00:00.000Z',
      })
    ).rejects.toMatchObject({
      status: 422,
      code: 'trade_apply_blocked',
      publicMessage: expect.stringContaining('賣出 120 股，但目前持有 100 股'),
    })

    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
    expect(window.localStorage.setItem).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('keeps a stale sell plus valid buys atomic instead of silently applying a filtered batch', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    const buys = Array.from({ length: 9 }, (_, index) => ({
      sourceRowId: `buy-${index + 1}`,
      sourceIndex: index + 1,
      date: '2026/07/18',
      code: String(2400 + index),
      name: `買進 ${index + 1}`,
      action: '買進',
      qty: 100,
      price: 50 + index,
    }))
    const batch = [
      {
        sourceRowId: 'stale-sell',
        sourceIndex: 0,
        date: '2026/07/18',
        code: '2330',
        name: '台積電',
        action: '賣出',
        qty: 100,
        price: 960,
      },
      ...buys,
    ]
    let blockedError = null

    try {
      await persistTradeApply({
        portfolioId: 'me',
        holdings: [],
        tradeLog: [],
        setHoldings,
        setTradeLog,
        trades: batch,
        now: new Date('2026-07-18T04:00:00.000Z'),
        disclaimerAckedAt: '2026-07-18T00:00:00.000Z',
      })
    } catch (error) {
      blockedError = error
    }

    expect(blockedError).toMatchObject({
      code: 'trade_apply_blocked',
      applied: false,
      blockReasons: [expect.stringContaining('2330 台積電')],
      errors: [
        expect.objectContaining({
          type: 'sell-overshoot',
          errorCode: 'sell_overshoot',
          sourceRowId: 'stale-sell',
          sourceIndex: 0,
          code: '2330',
          selectable: true,
        }),
      ],
    })

    // Rejected means rejected: none of the nine valid buys may leak through.
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
    expect(window.localStorage.setItem).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()

    // A filtered batch is a separate, explicit caller decision. Only after the
    // rejected row is selected by sourceRowId and removed do the nine buys apply.
    const rejectedSourceRowIds = new Set(
      blockedError.errors.map((rowError) => rowError.sourceRowId)
    )
    const filteredBatch = batch.filter((trade) => !rejectedSourceRowIds.has(trade.sourceRowId))
    expect(filteredBatch).toHaveLength(9)

    const filteredResult = await persistTradeApply({
      portfolioId: 'me',
      holdings: [],
      tradeLog: [],
      setHoldings,
      setTradeLog,
      trades: filteredBatch,
      now: new Date('2026-07-18T04:01:00.000Z'),
      disclaimerAckedAt: '2026-07-18T00:00:00.000Z',
    })

    expect(filteredResult).toMatchObject({
      applied: true,
      auditSaved: true,
      retryable: false,
    })
    expect(filteredResult.entries).toHaveLength(9)
    expect(setHoldings).toHaveBeenCalledTimes(1)
    expect(setTradeLog).toHaveBeenCalledTimes(1)
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('applies trades to holdings, tradeLog, localStorage, and audit endpoint', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    const result = await persistTradeApply({
      portfolioId: 'me',
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }],
      tradeLog: [],
      setHoldings,
      setTradeLog,
      trades: [{ code: '2454', name: '聯發科', action: '買進', qty: 2, price: 1250 }],
      tradeDate: '2026-04-26',
      now: new Date('2026-04-26T04:00:00.000Z'),
      disclaimerAckedAt: '2026-04-26T00:00:00.000Z',
    })

    expect(result.entries[0]).toMatchObject({ code: '2454', qty: 2, price: 1250 })
    expect(result.appliedAt).toBe('2026-04-26T04:00:00.000Z')
    expect(result).toMatchObject({
      applied: true,
      auditSaved: true,
      retryable: false,
    })
    expect(setHoldings).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ code: '2454' })])
    )
    expect(setTradeLog).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ code: '2454' })])
    )
    expect(window.localStorage.setItem).toHaveBeenCalledWith(
      'pf-me-holdings-v2',
      expect.stringContaining('2454')
    )
    expect(window.localStorage.setItem).toHaveBeenCalledWith(
      'pf-me-log-v2',
      expect.stringContaining('2454')
    )
    expect(global.fetch).toHaveBeenCalledWith('/api/trade-audit', expect.any(Object))
    const auditPayload = JSON.parse(global.fetch.mock.calls.at(-1)?.[1]?.body || '{}')
    expect(auditPayload.appliedAt).toBe('2026-04-26T04:00:00.000Z')
  })

  it.each([
    ['network rejection', () => Promise.reject(new Error('audit network unavailable')), true],
    ['HTTP 503 failure', () => Promise.resolve({ ok: false, status: 503 }), true],
    ['HTTP 401 failure', () => Promise.resolve({ ok: false, status: 401 }), false],
  ])(
    'classifies audit retryability honestly after a %s',
    async (_label, auditResponse, expectedRetryable) => {
      const setHoldings = vi.fn()
      const setTradeLog = vi.fn()
      global.fetch = vi.fn(auditResponse)

      const result = await persistTradeApply({
        portfolioId: 'me',
        holdings: [],
        tradeLog: [],
        setHoldings,
        setTradeLog,
        trades: [{ code: '2454', name: '聯發科', action: '買進', qty: 2, price: 1250 }],
        tradeDate: '2026-04-26',
        now: new Date('2026-04-26T04:00:00.000Z'),
        disclaimerAckedAt: '2026-04-26T00:00:00.000Z',
      })

      expect(result).toMatchObject({
        applied: true,
        auditSaved: false,
        retryable: expectedRetryable,
      })
      expect(setHoldings).toHaveBeenCalledTimes(1)
      expect(setTradeLog).toHaveBeenCalledTimes(1)
      expect(window.localStorage.setItem).toHaveBeenCalledWith(
        'pf-me-holdings-v2',
        expect.stringContaining('2454')
      )
    }
  )

  it('rejects localStorage quota failure before state setters or audit side effects', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    window.localStorage.setItem.mockImplementation(() => {
      throw buildQuotaExceededError()
    })

    await expect(
      persistTradeApply({
        portfolioId: 'me',
        holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }],
        tradeLog: [],
        setHoldings,
        setTradeLog,
        trades: [{ code: '2454', name: '聯發科', action: '買進', qty: 2, price: 1250 }],
        tradeDate: '2026-04-26',
        now: new Date('2026-04-26T04:00:00.000Z'),
        disclaimerAckedAt: '2026-04-26T00:00:00.000Z',
      })
    ).rejects.toMatchObject({
      status: 507,
      code: 'trade_local_storage_failed',
      publicMessage: '本機儲存失敗（空間不足？），未寫入部位，請清理空間後重試',
    })

    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('rolls back the holdings key when tradeLog localStorage write fails', async () => {
    const storage = installLocalStorageMap([
      ['pf-me-holdings-v2', '[{"code":"OLD","qty":1}]'],
      ['pf-me-log-v2', '[{"id":"old-log"}]'],
    ])
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    window.localStorage.setItem.mockImplementation((key, value) => {
      if (key === 'pf-me-log-v2') throw buildQuotaExceededError()
      storage.set(String(key), String(value))
    })

    await expect(
      persistTradeApply({
        portfolioId: 'me',
        holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }],
        tradeLog: [{ id: 'old-log', code: 'OLD' }],
        setHoldings,
        setTradeLog,
        trades: [{ code: '2454', name: '聯發科', action: '買進', qty: 2, price: 1250 }],
        tradeDate: '2026-04-26',
        now: new Date('2026-04-26T04:00:00.000Z'),
        disclaimerAckedAt: '2026-04-26T00:00:00.000Z',
      })
    ).rejects.toMatchObject({
      code: 'trade_local_storage_failed',
    })

    expect(storage.get('pf-me-holdings-v2')).toBe('[{"code":"OLD","qty":1}]')
    expect(storage.get('pf-me-log-v2')).toBe('[{"id":"old-log"}]')
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('rejects apply before any side effects when disclaimerAckedAt is missing', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    await expect(
      persistTradeApply({
        portfolioId: 'me',
        holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }],
        tradeLog: [],
        setHoldings,
        setTradeLog,
        trades: [{ code: '2454', name: '聯發科', action: '買進', qty: 2, price: 1250 }],
        tradeDate: '2026-04-26',
        now: new Date('2026-04-26T04:00:00.000Z'),
      })
    ).rejects.toMatchObject({
      status: 428,
      code: 'trade_disclaimer_required',
      publicMessage: '套用前需先簽署使用聲明。',
    })

    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
    expect(window.localStorage.setItem).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  // B-NEW-001 (full-sweep 2026-05-25): persistTradeApply now accepts
  // an optional `tradeNote` which flows into trade-log memo fields
  // (`memoQuestions: ['交易備註']` + `memoAnswers: [note]`) and the
  // audit payload's `memoAnswers`. Empty / whitespace-only notes are
  // skipped so the legacy "no memo" entries stay byte-stable.
  it('B-NEW-001: persistTradeApply maps non-empty tradeNote to memoQuestions / memoAnswers', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    let capturedAuditBody = null
    global.fetch = vi.fn((url, init) => {
      capturedAuditBody = init?.body ? JSON.parse(init.body) : null
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
    })

    const result = await persistTradeApply({
      portfolioId: 'me',
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }],
      tradeLog: [],
      setHoldings,
      setTradeLog,
      trades: [{ code: '2330', name: '台積電', action: '買進', qty: 5, price: 960 }],
      tradeDate: '2026-04-26',
      now: new Date('2026-04-26T04:00:00.000Z'),
      disclaimerAckedAt: '2026-04-26T00:00:00.000Z',
      tradeNote: '這次加碼是因為法人連續買超 3 天',
    })

    // The memo answer survives into the trade-log entry's `qa[]`
    // array (the canonical shape produced by `buildTradeLogEntries`).
    expect(result.entries[0]).toMatchObject({
      code: '2330',
      qa: [{ q: '交易備註', a: '這次加碼是因為法人連續買超 3 天' }],
    })
    // And into the audit payload.
    expect(capturedAuditBody?.after?.memoAnswers).toEqual(['這次加碼是因為法人連續買超 3 天'])
  })

  it('B-NEW-001: empty / whitespace tradeNote leaves entries memo-free (no fake 交易備註)', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    let capturedAuditBody = null
    global.fetch = vi.fn((url, init) => {
      capturedAuditBody = init?.body ? JSON.parse(init.body) : null
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
    })

    const result = await persistTradeApply({
      portfolioId: 'me',
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }],
      tradeLog: [],
      setHoldings,
      setTradeLog,
      trades: [{ code: '2330', name: '台積電', action: '買進', qty: 5, price: 960 }],
      tradeDate: '2026-04-26',
      now: new Date('2026-04-26T04:00:00.000Z'),
      disclaimerAckedAt: '2026-04-26T00:00:00.000Z',
      tradeNote: '   ', // whitespace only — must NOT mint a fake memo
    })

    // Empty note → entry's qa[] stays empty (no fake memoQ surfacing).
    expect(result.entries[0].qa).toEqual([])
    expect(capturedAuditBody?.after?.memoAnswers).toEqual([])
  })
})

// A4: realised profit and loss was read by the preview and the log page, but no
// code ever produced it, so the log total was always 0.
describe('A4: realised profit and loss of a sale', () => {
  const HOLDINGS = [{ code: '2330', name: '台積電', qty: 2000, cost: 500, price: 600 }]
  const sell = (overrides = {}) => ({
    code: '2330',
    name: '台積電',
    action: '賣出',
    qty: 1000,
    price: 612.5,
    date: '2026/12/01',
    ...overrides,
  })

  beforeEach(() => {
    installLocalStorageMap()
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
  })

  it('is the quantity sold times price minus average cost', () => {
    const preview = previewTradeApply({ holdings: HOLDINGS, trades: [sell()] })
    expect(preview.trades[0]).toMatchObject({ realized: 112500, realizedCost: 500 })
    expect(preview.realizedPnl).toBe(112500)
    expect(preview.realizedUnknownCount).toBe(0)
  })

  it.each([
    ['00981A', '00981a'],
    ['00981a', '00981A'],
  ])('finds holding %s when the sale says %s', (heldCode, soldCode) => {
    const preview = previewTradeApply({
      holdings: [{ code: heldCode, name: '示範基金', qty: 2000, cost: 10, price: 12 }],
      trades: [sell({ code: soldCode, name: '示範基金', price: 12 })],
    })
    expect(preview.trades[0]).toMatchObject({ realized: 2000, realizedCost: 10 })
  })

  it('checks the sale against the same row it will reduce when old data has the code twice', () => {
    const preview = previewTradeApply({
      holdings: [
        { code: '00981A', name: '示範基金', qty: 1000, cost: 10, price: 12 },
        { code: '00981a', name: '示範基金', qty: 2000, cost: 10, price: 12 },
      ],
      trades: [sell({ code: '00981a', name: '示範基金', qty: 1500, price: 12 })],
    })
    expect(preview.blockReasons).toHaveLength(1)
  })

  it('uses the average cost at that moment, after an earlier purchase in the same batch', () => {
    const preview = previewTradeApply({
      holdings: HOLDINGS,
      trades: [
        sell({ qty: 1000, price: 700, date: '2026/12/02' }),
        { ...sell(), action: '買進', qty: 2000, price: 600, date: '2026/12/01' },
      ],
    })
    // (2000 × 500 + 2000 × 600) / 4000 = 550
    expect(preview.trades[1]).toMatchObject({ action: '賣出', realizedCost: 550, realized: 150000 })
  })

  it('keeps an unknown cost unknown instead of counting the whole sale as profit', () => {
    const preview = previewTradeApply({
      holdings: [
        { code: '2330', name: '台積電', qty: 2000, cost: null, price: 600 },
        { code: '2317', name: '鴻海', qty: 1000, cost: 100, price: 120 },
      ],
      trades: [sell(), sell({ code: '2317', name: '鴻海', price: 90 })],
    })
    expect(preview.trades[0]).toMatchObject({ realized: null, realizedNote: 'cost-unknown' })
    expect(preview.realizedPnl).toBe(-10000)
    expect(preview.realizedUnknownCount).toBe(1)
  })

  it('has no total when no sale has a known cost, and 0 when nothing was sold', () => {
    const unknown = previewTradeApply({
      holdings: [{ code: '2330', name: '台積電', qty: 2000, cost: null, price: 600 }],
      trades: [sell()],
    })
    expect(unknown.realizedPnl).toBeNull()
    const buyOnly = previewTradeApply({
      holdings: HOLDINGS,
      trades: [{ ...sell(), action: '買進' }],
    })
    expect(buyOnly.realizedPnl).toBe(0)
    expect(buyOnly.trades[0]).not.toHaveProperty('realized')
  })

  it('does not put a figure on a sale larger than the position', () => {
    const preview = previewTradeApply({ holdings: HOLDINGS, trades: [sell({ qty: 3000 })] })
    expect(preview.blockReasons).toHaveLength(1)
    expect(preview.realizedPnl).toBeNull()
  })

  it('ignores a figure that arrives with the pasted or parsed row', () => {
    const preview = previewTradeApply({
      holdings: HOLDINGS,
      trades: [
        sell({ realized: 999, realizedCost: 1, realizedNote: 'x' }),
        { ...sell({ realized: 999 }), action: '買進' },
      ],
    })
    const sold = preview.trades.find((trade) => trade.action === '賣出')
    const bought = preview.trades.find((trade) => trade.action === '買進')
    expect(sold).toMatchObject({ realized: 112500, realizedCost: 500 })
    expect(sold).not.toHaveProperty('realizedNote')
    expect(bought).not.toHaveProperty('realized')
  })

  it('is stored on the log entry, on this device and in the audit record', async () => {
    const storage = installLocalStorageMap()
    const result = await persistTradeApply({
      portfolioId: 'me',
      holdings: HOLDINGS,
      tradeLog: [],
      trades: [sell(), { ...sell({ code: '2317', name: '鴻海' }), action: '買進' }],
      now: new Date('2026-12-01T05:00:00.000Z'),
      disclaimerAckedAt: '2026-12-01T04:59:00.000Z',
    })
    const stored = JSON.parse(storage.get('pf-me-log-v2'))
    const sold = stored.find((entry) => entry.action === '賣出')
    const bought = stored.find((entry) => entry.action === '買進')
    expect(sold).toMatchObject({ code: '2330', realized: 112500, realizedCost: 500 })
    expect(bought).not.toHaveProperty('realized')
    const posted = JSON.parse(global.fetch.mock.calls[0][1].body)
    expect(posted.after.appendedTradeLogEntries).toEqual(result.entries)
    expect(posted.after.appendedTradeLogEntries).toContainEqual(
      expect.objectContaining({ code: '2330', realized: 112500 })
    )
  })
})

describe('PD-63: A-1 audit timeout, A-2 same-day ordering, A-3 warrant precision, and minors', () => {
  beforeEach(() => {
    installLocalStorageMap()
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
  })

  it('A-1: times out a hanging audit POST after 10s while keeping holdings and tradeLog saved', async () => {
    vi.useFakeTimers()
    try {
      const storage = installLocalStorageMap()
      const setHoldings = vi.fn()
      const setTradeLog = vi.fn()
      let capturedSignal = null
      global.fetch = vi.fn((_url, init) => {
        capturedSignal = init?.signal ?? null
        return new Promise(() => {})
      })

      const applyPromise = persistTradeApply({
        portfolioId: 'me',
        holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 100, price: 110 }],
        tradeLog: [],
        setHoldings,
        setTradeLog,
        trades: [{ code: '2330', name: '台積電', action: '買進', qty: 1000, price: 110 }],
        tradeDate: '2026/12/23',
        now: new Date('2026-12-23T05:00:00.000Z'),
        disclaimerAckedAt: '2026-12-23T00:00:00.000Z',
      })

      await vi.advanceTimersByTimeAsync(10_000)
      const result = await applyPromise

      expect(result).toMatchObject({
        applied: true,
        auditSaved: false,
        retryable: true,
      })
      expect(capturedSignal?.aborted).toBe(true)
      const storedHoldings = JSON.parse(storage.get('pf-me-holdings-v2'))
      const storedLog = JSON.parse(storage.get('pf-me-log-v2'))
      expect(storedHoldings[0]).toMatchObject({ code: '2330', qty: 2000, cost: 105 })
      expect(storedLog).toHaveLength(1)
      expect(setHoldings).toHaveBeenCalledTimes(1)
      expect(setTradeLog).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('A-2: sorts same-day trades by trade time when all trades have timestamps', () => {
    const preview = previewTradeApply({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 100, price: 120 }],
      trades: [
        {
          sourceRowId: 'buy-later',
          sourceIndex: 0,
          date: '2026/12/23',
          time: '13:00:05',
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 110,
        },
        {
          sourceRowId: 'sell-earlier',
          sourceIndex: 1,
          date: '2026/12/23',
          time: '09:05:01',
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 1000,
          price: 120,
        },
      ],
    })

    expect(preview.sameDayOrderAssumed).toBe(false)
    expect(preview.sameDayOrderNote).toBe('')
    expect(preview.trades.map((t) => t.sourceRowId)).toEqual(['sell-earlier', 'buy-later'])
    expect(preview.after[0]).toMatchObject({ code: '2330', qty: 1000, cost: 110 })
    expect(preview.realizedPnl).toBe(20000)
  })

  it('A-2: breaks same-minute ties using seconds', () => {
    const preview = previewTradeApply({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 100, price: 120 }],
      trades: [
        {
          sourceRowId: 'later-sec',
          sourceIndex: 0,
          date: '2026/12/23',
          time: '09:05:45',
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 110,
        },
        {
          sourceRowId: 'earlier-sec',
          sourceIndex: 1,
          date: '2026/12/23',
          time: '09:05:01',
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 1000,
          price: 120,
        },
      ],
    })

    expect(preview.trades.map((t) => t.sourceRowId)).toEqual(['earlier-sec', 'later-sec'])
    expect(preview.after[0]).toMatchObject({ code: '2330', qty: 1000, cost: 110 })
    expect(preview.realizedPnl).toBe(20000)
  })

  it('A-2: falls back to pasted order and flags sameDayOrderAssumed when any trade lacks time', () => {
    const preview = previewTradeApply({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 100, price: 120 }],
      trades: [
        {
          sourceRowId: 'buy-first',
          sourceIndex: 0,
          date: '2026/12/23',
          time: '13:00:05',
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 110,
        },
        {
          sourceRowId: 'sell-second-no-time',
          sourceIndex: 1,
          date: '2026/12/23',
          time: '',
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 1000,
          price: 120,
        },
      ],
    })

    expect(preview.sameDayOrderAssumed).toBe(true)
    expect(preview.sameDayOrderNote).toContain('照貼上的順序算')
    expect(preview.trades.map((t) => t.sourceRowId)).toEqual(['buy-first', 'sell-second-no-time'])
    expect(preview.after[0]).toMatchObject({ code: '2330', qty: 1000, cost: 105 })
    expect(preview.realizedPnl).toBe(15000)
  })

  it('A-2: explains ordering suspicion when day-trade sell precedes buy with 0 held', () => {
    const preview = previewTradeApply({
      holdings: [],
      trades: [
        {
          sourceRowId: 'sell-row',
          sourceIndex: 0,
          date: '2026/12/23',
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 1000,
          price: 120,
        },
        {
          sourceRowId: 'buy-row',
          sourceIndex: 1,
          date: '2026/12/23',
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 110,
        },
      ],
    })

    expect(preview.warnings[0]).toMatchObject({
      type: 'sell-overshoot',
      orderSuspected: true,
    })
    expect(preview.blockReasons[0]).toContain('持有 0 股')
    expect(preview.blockReasons[0]).toContain('順序')
    expect(preview.blockReasons[0]).toContain('不要直接排除賣出')
  })

  it('A-3: keeps 4 decimal places on warrant avg cost and computes realized P&L from unrounded avg cost', () => {
    const exactHalf = previewTradeApply({
      holdings: [],
      trades: [
        {
          date: '2026/12/21',
          code: '053848',
          name: '測試權證',
          action: '買進',
          qty: 100000,
          price: 0.33,
        },
        {
          date: '2026/12/22',
          code: '053848',
          name: '測試權證',
          action: '買進',
          qty: 100000,
          price: 0.34,
        },
        {
          date: '2026/12/23',
          code: '053848',
          name: '測試權證',
          action: '賣出',
          qty: 200000,
          price: 0.34,
        },
      ],
    })
    expect(exactHalf.trades[2]).toMatchObject({ realizedCost: 0.335, realized: 1000 })
    expect(exactHalf.realizedPnl).toBe(1000)

    const repeating = previewTradeApply({
      holdings: [],
      trades: [
        {
          date: '2026/12/20',
          code: '053848',
          name: '測試權證',
          action: '買進',
          qty: 100000,
          price: 0.33,
        },
        {
          date: '2026/12/21',
          code: '053848',
          name: '測試權證',
          action: '買進',
          qty: 100000,
          price: 0.33,
        },
        {
          date: '2026/12/22',
          code: '053848',
          name: '測試權證',
          action: '買進',
          qty: 100000,
          price: 0.34,
        },
        {
          date: '2026/12/23',
          code: '053848',
          name: '測試權證',
          action: '賣出',
          qty: 300000,
          price: 0.34,
        },
      ],
    })
    // Unrounded avg cost is (0.33*100k + 0.33*100k + 0.34*100k) / 300k = 100000 / 300000 = 1/3.
    // Realized = 300000 * (0.34 - 1/3) = 102000 - 100000 = 2000 (not 2010 from 0.3333).
    expect(repeating.trades[3]).toMatchObject({ realizedCost: 0.3333, realized: 2000 })
    expect(repeating.realizedPnl).toBe(2000)
  })

  it('A-3: reads legacy 2-decimal holdings cleanly without rewriting them', () => {
    const legacy = { code: '2330', name: '台積電', qty: 1000, cost: 106.67, price: 110 }
    const preview = previewTradeApply({
      holdings: [legacy],
      trades: [
        { date: '2026/12/23', code: '2330', name: '台積電', action: '賣出', qty: 500, price: 110 },
      ],
    })
    expect(preview.trades[0]).toMatchObject({ realizedCost: 106.67, realized: 1665 })
    expect(preview.after[0].cost).toBe(106.67)
    expect(legacy.cost).toBe(106.67)
  })

  it('Minor 1: skips negative qty instead of turning a buy into a sell', () => {
    const preview = previewTradeApply({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 100, price: 110 }],
      trades: [{ code: '2330', name: '台積電', action: '買進', qty: -1000, price: 110 }],
    })
    expect(preview.trades).toEqual([])
    expect(preview.changes).toEqual([])
    expect(preview.after[0]).toMatchObject({ code: '2330', qty: 1000 })
  })

  it('Minor 4: blocks AD 0115 dates instead of persisting them', () => {
    const preview = previewTradeApply({
      holdings: [],
      trades: [
        { date: '0115/12/23', code: '2330', name: '台積電', action: '買進', qty: 1000, price: 110 },
      ],
    })
    expect(preview.blockReasons[0]).toContain('0115/12/23')
    expect(preview.blockReasons[0]).toContain('2026')
    expect(preview.errors[0]).toMatchObject({ type: 'invalid-date', selectable: true })
  })

  it('minor 5 (補充二): timed day-trade sell-before-buy gives actionable advice without saying to reorder paste', () => {
    const preview = previewTradeApply({
      holdings: [],
      trades: [
        {
          sourceRowId: 'sell-row',
          sourceIndex: 0,
          date: '2026/12/23',
          time: '09:05',
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 1000,
          price: 120,
        },
        {
          sourceRowId: 'buy-row',
          sourceIndex: 1,
          date: '2026/12/23',
          time: '13:00',
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 110,
        },
      ],
    })
    expect(preview.blockReasons[0]).toContain('排除這筆賣出並套用買進')
    expect(preview.blockReasons[0]).not.toContain('把買進排在前面')
    expect(preview.blockReasons[0]).not.toContain('補上成交時間')
  })

  it('minor 7 (補充二): reports auditTimedOut true on timeout and false on HTTP 500', async () => {
    vi.useFakeTimers()
    try {
      global.fetch = vi.fn(() => new Promise(() => {}))
      const pending = persistTradeApply({
        portfolioId: 'me',
        holdings: [],
        tradeLog: [],
        trades: [
          {
            date: '2026/12/23',
            code: '2330',
            name: '台積電',
            action: '買進',
            qty: 1000,
            price: 110,
          },
        ],
        disclaimerAckedAt: '2026-12-23T01:00:00.000Z',
        auditTimeoutMs: 50,
      })
      await vi.advanceTimersByTimeAsync(50)
      const timedOut = await pending
      expect(timedOut).toMatchObject({ auditSaved: false, auditTimedOut: true })

      global.fetch = vi.fn(async () => ({ ok: false, status: 500 }))
      const failed = await persistTradeApply({
        portfolioId: 'me',
        holdings: [],
        tradeLog: [],
        trades: [
          {
            date: '2026/12/23',
            code: '2330',
            name: '台積電',
            action: '買進',
            qty: 1000,
            price: 110,
          },
        ],
        disclaimerAckedAt: '2026-12-23T01:00:00.000Z',
      })
      expect(failed).toMatchObject({ auditSaved: false, auditTimedOut: false })
    } finally {
      vi.useRealTimers()
    }
  })

  it('C-fix-12 item 1: buying more of an existing seed-fallback holding strips the flag and triggers conflict on next boot', async () => {
    const cloudHoldings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, value: 950000 },
      { code: '2317', name: '鴻海', qty: 2000, cost: 150, price: 160, value: 320000 },
    ]
    const seedHoldings = markSeedFallbackHoldings(cloudHoldings)
    const setHoldings = vi.fn()

    await persistTradeApply({
      portfolioId: 'me',
      holdings: seedHoldings,
      tradeLog: [],
      setHoldings,
      trades: [
        {
          date: '2026/12/24',
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 500,
          price: 960,
        },
      ],
      disclaimerAckedAt: '2026-12-24T01:00:00.000Z',
    })

    const persistedHoldings = JSON.parse(window.localStorage.getItem('pf-me-holdings-v2'))
    const stateHoldings = setHoldings.mock.calls[0][0]
    expect(persistedHoldings.every((row) => !(SEED_FALLBACK_FLAG in row))).toBe(true)
    expect(stateHoldings.every((row) => !(SEED_FALLBACK_FLAG in row))).toBe(true)
    expect(isSeedFallbackHoldings(persistedHoldings)).toBe(false)
    expect(isSeedFallbackHoldings(stateHoldings)).toBe(false)

    const boot = arbitrateHoldingsBootstrap({
      localHoldings: persistedHoldings,
      cloudHoldings,
      cloudVersion: 'v1',
      cloudAvailable: true,
      localKeyExists: true,
      localIsSeedFallback: isSeedFallbackHoldings(persistedHoldings),
      syncMeta: null,
      now: '2026-12-24T01:00:00.000Z',
    })
    expect(boot.decision).toBe('conflict')
    expect(boot.nextMeta.conflict.kind).toBe('migration')
    expect(boot.nextMeta.conflict.diff.qtyChanged).toEqual([
      expect.objectContaining({ code: '2330', name: '台積電', localQty: 1500, cloudQty: 1000 }),
    ])
  })

  it('C-fix-12 item 1: selling an existing seed-fallback holding strips the flag and triggers conflict on next boot', async () => {
    const cloudHoldings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, value: 950000 },
      { code: '2317', name: '鴻海', qty: 2000, cost: 150, price: 160, value: 320000 },
    ]
    const seedHoldings = markSeedFallbackHoldings(cloudHoldings)
    const setHoldings = vi.fn()

    await persistTradeApply({
      portfolioId: 'me',
      holdings: seedHoldings,
      tradeLog: [],
      setHoldings,
      trades: [
        {
          date: '2026/12/24',
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 500,
          price: 980,
        },
      ],
      disclaimerAckedAt: '2026-12-24T01:00:00.000Z',
    })

    const persistedHoldings = JSON.parse(window.localStorage.getItem('pf-me-holdings-v2'))
    const stateHoldings = setHoldings.mock.calls[0][0]
    expect(persistedHoldings.every((row) => !(SEED_FALLBACK_FLAG in row))).toBe(true)
    expect(stateHoldings.every((row) => !(SEED_FALLBACK_FLAG in row))).toBe(true)
    expect(isSeedFallbackHoldings(persistedHoldings)).toBe(false)
    expect(isSeedFallbackHoldings(stateHoldings)).toBe(false)

    const boot = arbitrateHoldingsBootstrap({
      localHoldings: persistedHoldings,
      cloudHoldings,
      cloudVersion: 'v1',
      cloudAvailable: true,
      localKeyExists: true,
      localIsSeedFallback: isSeedFallbackHoldings(persistedHoldings),
      syncMeta: null,
      now: '2026-12-24T01:00:00.000Z',
    })
    expect(boot.decision).toBe('conflict')
    expect(boot.nextMeta.conflict.kind).toBe('migration')
    expect(boot.nextMeta.conflict.diff.qtyChanged).toEqual([
      expect.objectContaining({ code: '2330', name: '台積電', localQty: 500, cloudQty: 1000 }),
    ])
  })

  it('C-fix-12 item 1: untouched seed-fallback holdings still adopt cloud', () => {
    const cloudHoldings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, value: 950000 },
      { code: '2317', name: '鴻海', qty: 2000, cost: 150, price: 160, value: 320000 },
    ]
    const seedHoldings = markSeedFallbackHoldings(cloudHoldings)
    expect(isSeedFallbackHoldings(seedHoldings)).toBe(true)

    const boot = arbitrateHoldingsBootstrap({
      localHoldings: seedHoldings,
      cloudHoldings,
      cloudVersion: 'v1',
      cloudAvailable: true,
      localKeyExists: false,
      localIsSeedFallback: isSeedFallbackHoldings(seedHoldings),
      syncMeta: null,
      now: '2026-12-24T01:00:00.000Z',
    })
    expect(boot.decision).toBe('adopt-cloud')
    expect(boot.shouldAdoptCloud).toBe(true)
  })

  it('C-fix-16 blocker: rejects without writing anything when portfolioId is missing or blank', async () => {
    vi.stubGlobal('localStorage', createReportStorage())
    try {
      const seededOwnerHoldings = JSON.stringify([
        { code: '2330', name: '台積電', qty: 2000, cost: 900 },
      ])
      const seededOwnerLog = JSON.stringify([{ id: 'orig-1' }])
      window.localStorage.setItem('pf-me-holdings-v2', seededOwnerHoldings)
      window.localStorage.setItem('pf-me-log-v2', seededOwnerLog)
      expect(window.localStorage.getItem('pf-me-holdings-v2')).toBe(seededOwnerHoldings)
      expect(window.localStorage.getItem('pf-me-log-v2')).toBe(seededOwnerLog)
      const beforeSnapshot = {
        holdings: window.localStorage.getItem('pf-me-holdings-v2'),
        tradeLog: window.localStorage.getItem('pf-me-log-v2'),
      }
      const setHoldings = vi.fn()
      const setTradeLog = vi.fn()
      const fetchSpy = vi.fn()
      global.fetch = fetchSpy

      for (const badPid of [undefined, '', '   ']) {
        await expect(
          persistTradeApply({
            portfolioId: badPid,
            holdings: [],
            tradeLog: [],
            setHoldings,
            setTradeLog,
            trades: [
              {
                date: '2026/12/24',
                code: '9901',
                name: '測試甲',
                action: '買進',
                qty: 1000,
                price: 50,
              },
            ],
            disclaimerAckedAt: '2026-12-24T01:00:00.000Z',
          })
        ).rejects.toMatchObject({
          code: 'trade_portfolio_id_required',
          publicMessage: '不知道要記到哪個組合，這筆沒有記',
        })
      }

      expect(window.localStorage.getItem('pf-me-holdings-v2')).toBe(beforeSnapshot.holdings)
      expect(window.localStorage.getItem('pf-me-log-v2')).toBe(beforeSnapshot.tradeLog)
      expect(setHoldings).not.toHaveBeenCalled()
      expect(setTradeLog).not.toHaveBeenCalled()
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('C-fix-16 blocker: writes non-owner trades only to that portfolio and sends matching audit portfolioId', async () => {
    vi.stubGlobal('localStorage', createReportStorage())
    try {
      const ownerHoldings = JSON.stringify([
        { code: '2330', name: '台積電', qty: 2000, cost: 900 },
        { code: '2317', name: '鴻海', qty: 3000, cost: 150 },
      ])
      const ownerLog = JSON.stringify([{ id: 'owner-log-1' }])
      window.localStorage.setItem('pf-me-holdings-v2', ownerHoldings)
      window.localStorage.setItem('pf-me-log-v2', ownerLog)
      expect(window.localStorage.getItem('pf-me-holdings-v2')).toBe(ownerHoldings)
      expect(window.localStorage.getItem('pf-me-log-v2')).toBe(ownerLog)

      const fetchSpy = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
      global.fetch = fetchSpy
      const setHoldings = vi.fn()
      const setTradeLog = vi.fn()

      await persistTradeApply({
        portfolioId: 'demoinsider',
        holdings: [{ code: '9901', name: '測試甲', qty: 1000, cost: 50 }],
        tradeLog: [],
        setHoldings,
        setTradeLog,
        trades: [
          {
            date: '2026/12/24',
            code: '2330',
            name: '台積電',
            action: '買進',
            qty: 1000,
            price: 960,
          },
        ],
        disclaimerAckedAt: '2026-12-24T01:00:00.000Z',
      })

      expect(window.localStorage.getItem('pf-me-holdings-v2')).toBe(ownerHoldings)
      expect(window.localStorage.getItem('pf-me-log-v2')).toBe(ownerLog)
      const demoHoldings = JSON.parse(window.localStorage.getItem('pf-demoinsider-holdings-v2'))
      expect(demoHoldings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: '9901', qty: 1000 }),
          expect.objectContaining({ code: '2330', qty: 1000 }),
        ])
      )
      expect(JSON.parse(window.localStorage.getItem('pf-demoinsider-log-v2'))).toHaveLength(1)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(JSON.parse(fetchSpy.mock.calls[0][1].body).portfolioId).toBe('demoinsider')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('C-fix-7 #4e: previewTradeApply rejects fractional and malformed-comma share quantities', () => {
    for (const badQty of ['1.08', 1.08, '1,08']) {
      const preview = previewTradeApply({
        holdings: [],
        trades: [
          {
            code: '9901',
            name: '測試甲',
            action: '買進',
            qty: badQty,
            price: 100,
            date: '2026/12/23',
          },
        ],
      })
      expect(preview.trades).toEqual([])
      expect(preview.after).toEqual([])
    }
  })

  it('F3: matches ticker codes case-insensitively and trimmed while preserving stored holding codes', () => {
    const buyPreview = previewTradeApply({
      holdings: [{ code: '00637l', name: '元大滬深300正2', qty: 1000, cost: 20, price: 20 }],
      trades: [
        {
          code: '00637L',
          name: '元大滬深300正2',
          action: '買進',
          qty: 1000,
          price: 22,
          date: '2026/12/23',
        },
      ],
    })
    expect(buyPreview.blockReasons).toEqual([])
    expect(buyPreview.after).toHaveLength(1)
    expect(buyPreview.after[0]).toMatchObject({ code: '00637l', qty: 2000, cost: 21 })
    expect(buyPreview.changes).toEqual([
      expect.objectContaining({ code: '00637l', beforeQty: 1000, afterQty: 2000 }),
    ])

    const sellPreview = previewTradeApply({
      holdings: [{ code: ' 00637l ', name: '元大滬深300正2', qty: 1000, cost: 20, price: 20 }],
      trades: [
        {
          code: '00637L',
          name: '元大滬深300正2',
          action: '賣出',
          qty: 500,
          price: 25,
          date: '2026/12/23',
        },
      ],
    })
    expect(sellPreview.blockReasons).toEqual([])
    expect(sellPreview.after).toHaveLength(1)
    expect(sellPreview.after[0]).toMatchObject({ code: '00637l', qty: 500 })
    expect(sellPreview.realizedPnl).toBe(2500)

    const invalidQtyPreview = previewTradeApply({
      holdings: [{ code: '00637l', name: '元大滬深300正2', qty: 'N/A', cost: 20 }],
      trades: [
        {
          code: '00637L',
          name: '元大滬深300正2',
          action: '賣出',
          qty: 500,
          price: 25,
          date: '2026/12/23',
        },
      ],
    })
    expect(invalidQtyPreview.warnings).toEqual([
      expect.objectContaining({ type: 'invalid-holding-qty' }),
    ])
  })

  it('Round 9: keeps loggedAt monotonic within 10m clock skew (including same-ms and undone rows) without changing audit appliedAt or normal/11m/corrupt/empty cases', async () => {
    vi.stubGlobal('localStorage', createReportStorage())
    try {
      const fetchSpy = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
      global.fetch = fetchSpy
      const baseTrade = {
        date: '2026/12/20',
        code: '2330',
        name: '台積電',
        action: '買進',
        qty: 1000,
        price: 1000,
      }
      const now = new Date('2026-12-20T01:30:00.000Z')
      const baseHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1000 }]

      // Normal clock: full trade entry and audit payload match origin/main verbatim
      const expectedNormalEntry = {
        action: '買進',
        code: '2330',
        date: '2026/12/20',
        id: 17977302000000,
        loggedAt: '2026-12-20T01:30:00.000Z',
        name: '台積電',
        price: 1000,
        qa: [],
        qty: 1000,
        time: '',
      }
      const expectedNormalAuditBody = {
        portfolioId: 'me',
        action: 'trade.confirm',
        appliedAt: '2026-12-20T01:30:00.000Z',
        disclaimerAckedAt: '2026-12-20T01:00:00.000Z',
        before: {
          holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1000 }],
          tradeLogCount: 1,
        },
        after: {
          holdings: [
            {
              alert: '',
              alertUpdatedAt: null,
              code: '2330',
              cost: 950,
              expire: null,
              integrityIssue: null,
              name: '台積電',
              pct: 5.26,
              pnl: 100000,
              price: 1000,
              qty: 2000,
              targetPrice: null,
              type: '股票',
              value: 2000000,
            },
          ],
          tradeLogCount: 2,
          appendedTradeLogEntries: [expectedNormalEntry],
          targetPriceUpdates: [],
          memoAnswers: [],
        },
      }
      const normal = await persistTradeApply({
        portfolioId: 'me',
        holdings: baseHoldings,
        tradeLog: [{ id: 'old', loggedAt: '2026-12-20T01:20:00.000Z' }],
        setHoldings: vi.fn(),
        setTradeLog: vi.fn(),
        trades: [baseTrade],
        now,
        disclaimerAckedAt: '2026-12-20T01:00:00.000Z',
      })
      expect(normal.entries).toEqual([expectedNormalEntry])
      expect(normal.appliedAt).toBe('2026-12-20T01:30:00.000Z')
      expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toEqual(expectedNormalAuditBody)

      // Same millisecond: bumped by +1ms while audit appliedAt stays now
      const sameMs = await persistTradeApply({
        portfolioId: 'me',
        holdings: baseHoldings,
        tradeLog: [{ id: 'eq', loggedAt: '2026-12-20T01:30:00.000Z' }],
        setHoldings: vi.fn(),
        setTradeLog: vi.fn(),
        trades: [baseTrade],
        now,
        disclaimerAckedAt: '2026-12-20T01:00:00.000Z',
      })
      expect(sameMs.entries[0].loggedAt).toBe('2026-12-20T01:30:00.001Z')
      expect(sameMs.entries[0].id).toBe(17977302000010)
      expect(sameMs.appliedAt).toBe('2026-12-20T01:30:00.000Z')
      expect(JSON.parse(fetchSpy.mock.calls[1][1].body).appliedAt).toBe('2026-12-20T01:30:00.000Z')

      // Undone row 30s ahead: still counted as latest loggedAt
      const undoneAhead = await persistTradeApply({
        portfolioId: 'me',
        holdings: baseHoldings,
        tradeLog: [
          {
            id: 'undone-ahead',
            loggedAt: '2026-12-20T01:30:30.000Z',
            undoneAt: '2026-12-20T01:30:35.000Z',
          },
        ],
        setHoldings: vi.fn(),
        setTradeLog: vi.fn(),
        trades: [baseTrade],
        now,
        disclaimerAckedAt: '2026-12-20T01:00:00.000Z',
      })
      expect(undoneAhead.entries[0].loggedAt).toBe('2026-12-20T01:30:30.001Z')
      expect(undoneAhead.entries[0].id).toBe(17977302300010)
      expect(undoneAhead.appliedAt).toBe('2026-12-20T01:30:00.000Z')
      expect(JSON.parse(fetchSpy.mock.calls[2][1].body).appliedAt).toBe('2026-12-20T01:30:00.000Z')

      // Fallback cases (>10m ahead, corrupt loggedAt, empty log) -> keep now verbatim
      const farAhead = await persistTradeApply({
        portfolioId: 'me',
        holdings: baseHoldings,
        tradeLog: [{ id: 'far', loggedAt: '2026-12-20T01:41:00.000Z' }],
        setHoldings: vi.fn(),
        setTradeLog: vi.fn(),
        trades: [baseTrade],
        now,
        disclaimerAckedAt: '2026-12-20T01:00:00.000Z',
      })
      expect(farAhead.entries[0].loggedAt).toBe('2026-12-20T01:30:00.000Z')
      expect(farAhead.entries[0].id).toBe(17977302000000)

      const corrupt = await persistTradeApply({
        portfolioId: 'me',
        holdings: baseHoldings,
        tradeLog: [{ id: 'bad', loggedAt: 'not-a-date' }],
        setHoldings: vi.fn(),
        setTradeLog: vi.fn(),
        trades: [baseTrade],
        now,
        disclaimerAckedAt: '2026-12-20T01:00:00.000Z',
      })
      expect(corrupt.entries[0].loggedAt).toBe('2026-12-20T01:30:00.000Z')
      expect(corrupt.entries[0].id).toBe(17977302000000)

      const empty = await persistTradeApply({
        portfolioId: 'me',
        holdings: baseHoldings,
        tradeLog: [],
        setHoldings: vi.fn(),
        setTradeLog: vi.fn(),
        trades: [baseTrade],
        now,
        disclaimerAckedAt: '2026-12-20T01:00:00.000Z',
      })
      expect(empty.entries[0].loggedAt).toBe('2026-12-20T01:30:00.000Z')
      expect(empty.entries[0].id).toBe(17977302000000)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  describe('PD-93 A3 · buy missing fee detection and comma fee parity', () => {
    it.each([
      ['missing', undefined],
      ['null', null],
      ['empty string', ''],
      ['em-dash', '—'],
    ])('isBuyTradeMissingFee returns true for %s buy fee', (_label, badFee) => {
      const trade = { action: '買進', code: '2330', qty: 1000, price: 950 }
      if (badFee !== undefined) trade.fee = badFee
      expect(isBuyTradeMissingFee(trade)).toBe(true)
    })

    it('isBuyTradeMissingFee handles BUY, 0, "0", "1,353", and sells accurately', () => {
      expect(isBuyTradeMissingFee({ action: 'BUY', code: '2330', qty: 1000, price: 950 })).toBe(
        true
      )
      expect(
        isBuyTradeMissingFee({ action: '買進', code: '2330', qty: 1000, price: 950, fee: 0 })
      ).toBe(false)
      expect(
        isBuyTradeMissingFee({ action: '買進', code: '2330', qty: 1000, price: 950, fee: '0' })
      ).toBe(false)
      expect(
        isBuyTradeMissingFee({ action: '買進', code: '2330', qty: 1000, price: 950, fee: '1,353' })
      ).toBe(false)
      expect(isBuyTradeMissingFee({ action: '賣出', code: '2330', qty: 1000, price: 950 })).toBe(
        false
      )
      expect(isBuyTradeMissingFee({ action: 'SELL', code: '2330', qty: 1000, price: 950 })).toBe(
        false
      )
    })

    it('counts missingBuyFeeCount for 3 buys (2 missing), sells only, and blocked batches', () => {
      const threeBuys = previewTradeApply({
        holdings: [],
        trades: [
          { code: '2330', name: '台積電', action: '買進', qty: 100, price: 950 },
          { code: '2317', name: '鴻海', action: '買進', qty: 100, price: 180, fee: '—' },
          { code: '2454', name: '聯發科', action: '買進', qty: 100, price: 1200, fee: 0 },
        ],
      })
      expect(threeBuys.missingBuyFeeCount).toBe(2)

      const sellsOnly = previewTradeApply({
        holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 900, price: 950, value: 95000 }],
        trades: [{ code: '2330', name: '台積電', action: '賣出', qty: 50, price: 960 }],
      })
      expect(sellsOnly.missingBuyFeeCount).toBe(0)

      const blocked = previewTradeApply({
        holdings: [{ code: '2330', name: '台積電', qty: 50, cost: 900, price: 950, value: 47500 }],
        trades: [
          { code: '2317', name: '鴻海', action: '買進', qty: 100, price: 180 },
          { code: '2330', name: '台積電', action: '賣出', qty: 100, price: 960 },
        ],
      })
      expect(blocked.blockReasons.length).toBeGreaterThan(0)
      expect(blocked.missingBuyFeeCount).toBe(1)
    })

    it('parses "1,353" buy fee in both preview.after and same-batch realizedCost', () => {
      const preview = previewTradeApply({
        holdings: [],
        trades: [
          {
            code: '2330',
            name: '台積電',
            action: '買進',
            qty: 1000,
            price: 950,
            fee: '1,353',
            date: '2026/05/07',
            time: '09:10',
          },
          {
            code: '2330',
            name: '台積電',
            action: '賣出',
            qty: 500,
            price: 960,
            date: '2026/05/07',
            time: '10:00',
          },
        ],
      })
      const expectedCost = (1000 * 950 + 1353) / 1000 // 951.353
      expect(preview.missingBuyFeeCount).toBe(0)
      expect(preview.after[0].cost).toBeCloseTo(expectedCost, 4)
      expect(preview.trades[1].realizedCost).toBeCloseTo(expectedCost, 4)
      expect(preview.trades[1].realized).toBeCloseTo((960 - expectedCost) * 500, 2)
    })

    it('preserves preview.after and persisted tradeLog entries with no extra stored fields (origin/main oracle)', () => {
      const trades = [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 100,
          price: 950,
          date: '2026/05/07',
          time: '09:10',
        },
        {
          code: '2454',
          name: '聯發科',
          action: '買進',
          qty: 100,
          price: 1200,
          fee: 1353,
          date: '2026/05/07',
          time: '09:15',
        },
        {
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 50,
          price: 970,
          date: '2026/05/07',
          time: '09:20',
        },
      ]
      const preview = previewTradeApply({ holdings: [], trades })
      // Hardcoded oracle captured from `origin/main:src/lib/tradeApply.js` + `buildTradeLogEntries`.
      expect(preview.after).toEqual([
        {
          code: '2330',
          name: '台積電',
          qty: 50,
          price: 970,
          cost: 950,
          type: '股票',
          alert: '',
          alertUpdatedAt: null,
          expire: null,
          value: 48500,
          pnl: 1000,
          pct: 2.11,
          targetPrice: null,
          integrityIssue: null,
        },
        {
          code: '2454',
          name: '聯發科',
          qty: 100,
          price: 1200,
          cost: 1213.53,
          type: '股票',
          alert: '',
          alertUpdatedAt: null,
          expire: null,
          value: 120000,
          pnl: -1353,
          pct: -1.11,
          targetPrice: null,
          integrityIssue: null,
        },
      ])
      const entries = buildTradeLogEntries({
        parsed: { trades: preview.trades },
        tradeDate: '2026/05/07',
        now: new Date('2026-05-07T02:00:00.000Z'),
      })
      expect(entries).toHaveLength(3)
      expect(entries).toEqual([
        {
          id: 17781192000000,
          loggedAt: '2026-05-07T02:00:00.000Z',
          date: '2026/05/07',
          time: '09:10',
          timeSource: 'explicit',
          action: '買進',
          code: '2330',
          name: '台積電',
          qty: 100,
          price: 950,
          qa: [],
        },
        {
          id: 17781192000001,
          loggedAt: '2026-05-07T02:00:00.000Z',
          date: '2026/05/07',
          time: '09:15',
          timeSource: 'explicit',
          action: '買進',
          code: '2454',
          name: '聯發科',
          qty: 100,
          price: 1200,
          qa: [],
          fee: 1353,
        },
        {
          id: 17781192000002,
          loggedAt: '2026-05-07T02:00:00.000Z',
          date: '2026/05/07',
          time: '09:20',
          timeSource: 'explicit',
          action: '賣出',
          code: '2330',
          name: '台積電',
          qty: 50,
          price: 970,
          qa: [],
          realized: 1000,
          realizedCost: 950,
        },
      ])
    })
  })
})
