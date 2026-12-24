// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { usePortfolioSnapshotRuntime } from '../../src/hooks/usePortfolioSnapshotRuntime.js'
import {
  APPLIED_TRADE_PATCHES_KEY,
  OVERVIEW_VIEW_MODE,
  OWNER_PORTFOLIO_ID,
  PORTFOLIO_ALIAS_TO_SUFFIX,
  PORTFOLIO_VIEW_MODE,
  PORTFOLIOS_KEY,
  VIEW_MODE_KEY,
} from '../../src/constants.js'
import {
  applyTradeBackfillPatchesIfNeeded,
  ensurePortfolioRegistry,
  normalizePortfolios,
  collectPortfolioBackupStorageForExport,
  normalizeBackupStorage,
  buildPortfoliosFromStorage,
  load,
  loadForPortfolio,
  loadPortfolioSnapshot,
  loadPortfolioSnapshotReadings,
  readFieldOutcome,
  loadPortfolioData,
  pfKey,
  readStorageValue,
  repairPersistedHoldingsIfNeeded,
  savePortfolioData,
  seedDemoinsiderIfNeeded,
} from '../../src/lib/portfolioUtils.js'
import { createCleanHoldingsSyncMeta, writeHoldingsSyncMeta } from '../../src/lib/holdingsSync.js'
import { writeEncryptedPortfolioField } from '../../src/lib/localStorageCrypto.js'
import { persistTradeApply } from '../../src/lib/tradeApply.js'

function createStorageMock(seed = {}) {
  const store = new Map(Object.entries(seed).map(([key, value]) => [key, JSON.stringify(value)]))

  return {
    getItem: vi.fn((key) => (store.has(key) ? store.get(key) : null)),
    setItem: vi.fn((key, value) => {
      store.set(key, String(value))
    }),
    removeItem: vi.fn((key) => {
      store.delete(key)
    }),
    clear: vi.fn(() => {
      store.clear()
    }),
    key: vi.fn((index) => Array.from(store.keys())[index] || null),
    get length() {
      return store.size
    },
  }
}

function installStorage(seed = {}) {
  const mock = createStorageMock(seed)
  Object.defineProperty(globalThis, 'localStorage', {
    value: mock,
    configurable: true,
    writable: true,
  })
  return mock
}

function buildAppTradeId(loggedAt, index = 0) {
  return Number(`${new Date(loggedAt).getTime()}${index}`)
}

describe('lib/portfolioUtils.js missing-cost persistence', () => {
  it('save/load/repair preserves a held null cost instead of folding it to zero', async () => {
    installStorage()
    const portfolioId = 'missing-cost-test'
    const key = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
    const input = [{ code: '2454', name: '聯發科', qty: 1, cost: null, price: 1200 }]

    const saved = await savePortfolioData(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings, input)
    expect(saved[0]).toMatchObject({
      cost: null,
      pnl: null,
      pct: null,
      integrityIssue: 'missing-cost',
    })
    expect(readStorageValue(key)[0].cost).toBeNull()

    const loaded = await loadPortfolioData(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings, [])
    expect(loaded[0]).toMatchObject({ cost: null, pnl: null, integrityIssue: 'missing-cost' })

    await repairPersistedHoldingsIfNeeded()
    expect(readStorageValue(key)[0].cost).toBeNull()
  })

  it('flags persisted zero cost when the strict trade log replays to the same quantity', async () => {
    const portfolioId = 'replayable-zero-cost'
    const holdingsKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
    const tradeLogKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog)
    installStorage({
      [PORTFOLIOS_KEY]: [
        { id: portfolioId, name: '可回推組合', isOwner: false, createdAt: '2026-01-01' },
      ],
      [holdingsKey]: [
        { code: '2454', name: '聯發科', qty: 100, cost: 0, price: 200, type: '股票' },
      ],
      // Persisted order is newest-first. The migration must establish trade-time order itself.
      [tradeLogKey]: [
        {
          id: buildAppTradeId('2026-02-02T02:00:00.000Z'),
          loggedAt: '2026-02-02T02:00:00.000Z',
          date: '2026/02/02',
          time: '10:00',
          action: '買進',
          code: '2454',
          name: '聯發科',
          qty: 60,
          price: 150,
          qa: [],
        },
        {
          id: buildAppTradeId('2026-01-02T02:00:00.000Z'),
          loggedAt: '2026-01-02T02:00:00.000Z',
          date: '2026/01/02',
          time: '10:00',
          action: '買進',
          code: '2454',
          name: '聯發科',
          qty: 40,
          price: 100,
          fee: 40,
          qa: [],
        },
      ],
    })

    await repairPersistedHoldingsIfNeeded()

    expect(readStorageValue(holdingsKey)[0]).toMatchObject({
      code: '2454',
      qty: 100,
      cost: null,
      replayedCostCandidate: 130.4,
      costRecoveryEvidence: 'strict-trade-log-replay-v1',
      integrityIssue: 'missing-cost',
    })
  })

  it('repair → buy → persist keeps the combined holding cost and integrity state unknown', async () => {
    const portfolioId = 'repaired-missing-cost-buy'
    const holdingsKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
    const tradeLogKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog)
    installStorage({
      [PORTFOLIOS_KEY]: [
        { id: portfolioId, name: '成本待確認組合', isOwner: false, createdAt: '2026-01-01' },
      ],
      [holdingsKey]: [
        { code: '2454', name: '聯發科', qty: 100, cost: 0, price: 200, type: '股票' },
      ],
      [tradeLogKey]: [
        {
          id: buildAppTradeId('2026-01-02T02:00:00.000Z'),
          loggedAt: '2026-01-02T02:00:00.000Z',
          date: '2026/01/02',
          time: '10:00',
          action: '買進',
          code: '2454',
          name: '聯發科',
          qty: 100,
          price: 100,
          qa: [],
        },
      ],
    })
    global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })

    await repairPersistedHoldingsIfNeeded()
    const repairedHoldings = readStorageValue(holdingsKey)
    expect(repairedHoldings[0]).toMatchObject({
      qty: 100,
      cost: null,
      pnl: null,
      pct: null,
      integrityIssue: 'missing-cost',
      replayedCostCandidate: 100,
      costRecoveryEvidence: 'strict-trade-log-replay-v1',
    })

    const result = await persistTradeApply({
      portfolioId,
      holdings: repairedHoldings,
      tradeLog: readStorageValue(tradeLogKey),
      trades: [
        {
          code: '2454',
          name: '聯發科',
          action: '買進',
          qty: 10,
          price: 200,
          date: '2026/03/03',
        },
      ],
      tradeDate: '2026/03/03',
      now: new Date('2026-03-03T02:00:00.000Z'),
      disclaimerAckedAt: '2026-03-03T01:00:00.000Z',
    })

    const expectedUnknownCostState = {
      qty: 110,
      cost: null,
      pnl: null,
      pct: null,
      integrityIssue: 'missing-cost',
      replayedCostCandidate: 100,
      costRecoveryEvidence: 'strict-trade-log-replay-v1',
    }
    expect(result.after[0]).toMatchObject(expectedUnknownCostState)
    expect(readStorageValue(holdingsKey)[0]).toMatchObject(expectedUnknownCostState)
  })

  it('keeps persisted zero as explicit zero when no trade log can reconstruct it', async () => {
    const portfolioId = 'unrecoverable-zero-cost'
    const holdingsKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
    installStorage({
      [PORTFOLIOS_KEY]: [
        { id: portfolioId, name: '不可回推組合', isOwner: false, createdAt: '2026-01-01' },
      ],
      [holdingsKey]: [
        { code: '0050', name: '元大台灣50', qty: 10, cost: 0, price: 60, type: 'ETF' },
      ],
    })

    await repairPersistedHoldingsIfNeeded()

    expect(readStorageValue(holdingsKey)[0]).toMatchObject({
      code: '0050',
      qty: 10,
      cost: 0,
      integrityIssue: null,
    })
  })

  it('does not trust a quantity-mismatched trade log', async () => {
    const portfolioId = 'partial-zero-cost-log'
    const holdingsKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
    const tradeLogKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog)
    installStorage({
      [PORTFOLIOS_KEY]: [
        { id: portfolioId, name: '部分交易組合', isOwner: false, createdAt: '2026-01-01' },
      ],
      [holdingsKey]: [
        { code: '2330', name: '台積電', qty: 10, cost: 0, price: 1000, type: '股票' },
      ],
      [tradeLogKey]: [
        {
          id: buildAppTradeId('2026-01-02T02:00:00.000Z'),
          loggedAt: '2026-01-02T02:00:00.000Z',
          date: '2026/01/02',
          time: '10:00',
          action: '買進',
          code: '2330',
          name: '台積電',
          qty: 9,
          price: 900,
          qa: [],
        },
      ],
    })

    await repairPersistedHoldingsIfNeeded()

    expect(readStorageValue(holdingsKey)[0].cost).toBe(0)
  })

  it('does not trust a trade log that lacks the app-generated QA shape', async () => {
    const portfolioId = 'malformed-zero-cost-log'
    const holdingsKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
    const tradeLogKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog)
    installStorage({
      [PORTFOLIOS_KEY]: [
        { id: portfolioId, name: '格式不完整組合', isOwner: false, createdAt: '2026-01-01' },
      ],
      [holdingsKey]: [
        { code: '2330', name: '台積電', qty: 10, cost: 0, price: 1000, type: '股票' },
      ],
      [tradeLogKey]: [
        {
          id: buildAppTradeId('2026-01-02T02:00:00.000Z'),
          loggedAt: '2026-01-02T02:00:00.000Z',
          date: '2026/01/02',
          time: '10:00',
          action: '買進',
          code: '2330',
          name: '台積電',
          qty: 10,
          price: 900,
        },
      ],
    })

    await repairPersistedHoldingsIfNeeded()

    expect(readStorageValue(holdingsKey)[0]).toMatchObject({
      cost: 0,
      integrityIssue: null,
    })
  })
})

describe('lib/portfolioUtils.js applyTradeBackfillPatchesIfNeeded', () => {
  beforeEach(async () => {
    installStorage()
    await savePortfolioData(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.holdings, [
      {
        code: '039108',
        name: '禾伸堂元富57購',
        qty: 8000,
        cost: 2.1,
        price: 2.1,
        type: '股票',
      },
    ])
    await savePortfolioData(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog, [])
    writeHoldingsSyncMeta(
      OWNER_PORTFOLIO_ID,
      createCleanHoldingsSyncMeta('cloud-v1', [
        {
          code: '039108',
          name: '禾伸堂元富57購',
          qty: 8000,
          cost: 2.1,
          price: 2.1,
          type: '股票',
        },
      ])
    )
  })

  it('applies missing trade backfill patch once and syncs owner holdings upstream', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ ok: true, version: 'cloud-v2' }) })

    const changed = await applyTradeBackfillPatchesIfNeeded({ fetchImpl })

    expect(changed).toBe(1)
    expect(readStorageValue(APPLIED_TRADE_PATCHES_KEY)).toEqual(['2026-03-25-sell-039108-5000'])

    const tradeLog = readStorageValue(pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog))
    expect(tradeLog[0]).toMatchObject({
      patchId: '2026-03-25-sell-039108-5000',
      action: '賣出',
      code: '039108',
      qty: 5000,
    })

    const holdings = readStorageValue(pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.holdings))
    expect(holdings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: '039108',
          qty: 3000,
        }),
      ])
    )

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl).toHaveBeenCalledWith('/api/brain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: expect.any(String),
    })
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toMatchObject({
      action: 'save-holdings',
      expectedVersion: 'cloud-v1',
      data: expect.arrayContaining([expect.objectContaining({ code: '039108', qty: 3000 })]),
    })
  })

  it('is idempotent when the patch has already been applied', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ ok: true, version: 'cloud-v2' }) })

    await applyTradeBackfillPatchesIfNeeded({ fetchImpl })
    const changed = await applyTradeBackfillPatchesIfNeeded({ fetchImpl })

    expect(changed).toBe(0)
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    const tradeLog = readStorageValue(pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog))
    const patchedEntries = tradeLog.filter(
      (item) => item?.patchId === '2026-03-25-sell-039108-5000'
    )
    expect(patchedEntries).toHaveLength(1)
  })

  it('skips the patch and never persists built-in rows or saves to host on a device without stored holdings', async () => {
    localStorage.removeItem(pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.holdings))
    localStorage.removeItem(pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog))
    localStorage.removeItem(APPLIED_TRADE_PATCHES_KEY)
    const fetchImpl = vi.fn()

    const changed = await applyTradeBackfillPatchesIfNeeded({ fetchImpl })

    expect(changed).toBe(0)
    expect(readStorageValue(APPLIED_TRADE_PATCHES_KEY)).toEqual(['2026-03-25-sell-039108-5000'])
    expect(
      localStorage.getItem(pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.holdings))
    ).toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('normalizes legacy watchlist tone keys when reading persisted storage', async () => {
    const watchlistKey = pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.watchlist)
    localStorage.setItem(
      watchlistKey,
      JSON.stringify([{ code: '4588', name: '玖鼎電力', scKey: 'olive' }])
    )

    const watchlist = await loadPortfolioData(
      OWNER_PORTFOLIO_ID,
      PORTFOLIO_ALIAS_TO_SUFFIX.watchlist,
      []
    )

    expect(watchlist).toEqual([
      expect.objectContaining({
        code: '4588',
        name: '玖鼎電力',
        scKey: 'positive',
      }),
    ])
  })

  it('creates the Demoinsider bootstrap portfolio with staged daily fixtures', async () => {
    localStorage.setItem(
      PORTFOLIOS_KEY,
      JSON.stringify([{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-24' }])
    )

    await seedDemoinsiderIfNeeded()

    const portfolios = readStorageValue(PORTFOLIOS_KEY)
    const insiderPortfolio = portfolios.find((portfolio) => portfolio.name === '示範乙')
    expect(insiderPortfolio).toBeTruthy()

    const history = readStorageValue(
      pfKey(insiderPortfolio.id, PORTFOLIO_ALIAS_TO_SUFFIX.analysisHistory)
    )
    const dailyReport = readStorageValue(
      pfKey(insiderPortfolio.id, PORTFOLIO_ALIAS_TO_SUFFIX.dailyReport)
    )

    expect(history).toHaveLength(2)
    expect(history.map((entry) => entry.analysisStage)).toEqual(['t1-confirmed', 't0-preliminary'])
    expect(history[0].aiInsight).not.toBe(history[1].aiInsight)
    expect(history[0].totalTodayPnl).not.toBe(history[1].totalTodayPnl)
    expect(dailyReport).toMatchObject({
      analysisStage: 't1-confirmed',
      analysisVersion: 2,
      rerunReason: 'finmind-confirmed',
    })
  })

  it('SWEEP-6 (#20): survives a corrupt non-array pf-portfolios-v1 instead of crashing the boot', async () => {
    // The old code did `.find` on the raw loaded value + a `[...portfolios]` spread, so any
    // non-array (or array-with-null) persisted value crashed the whole seed/boot sequence.
    localStorage.setItem(PORTFOLIOS_KEY, JSON.stringify({ not: 'an array' }))
    await seedDemoinsiderIfNeeded()
    const portfolios = readStorageValue(PORTFOLIOS_KEY)
    expect(Array.isArray(portfolios)).toBe(true)
    expect(portfolios.find((portfolio) => portfolio?.name === '示範乙')).toBeTruthy()
  })

  it('SWEEP-6 (#20): drops null entries in pf-portfolios-v1 without crashing', async () => {
    localStorage.setItem(
      PORTFOLIOS_KEY,
      JSON.stringify([null, { id: 'me', name: '我', isOwner: true, createdAt: '2026-04-24' }])
    )
    await seedDemoinsiderIfNeeded()
    const portfolios = readStorageValue(PORTFOLIOS_KEY)
    expect(portfolios.every((portfolio) => portfolio != null)).toBe(true)
    expect(portfolios.find((portfolio) => portfolio?.name === '示範乙')).toBeTruthy()
  })

  it('backfills missing Demoinsider staged reports without overwriting existing holdings', async () => {
    localStorage.setItem(
      PORTFOLIOS_KEY,
      JSON.stringify([
        { id: 'me', name: '我', isOwner: true, createdAt: '2026-04-24' },
        { id: '9990', name: '示範乙', isOwner: false, createdAt: '2026-04-24' },
      ])
    )

    await savePortfolioData('9990', PORTFOLIO_ALIAS_TO_SUFFIX.holdings, [
      { code: '2489', name: '瑞軒', qty: 100, cost: 40, price: 42, type: '股票' },
    ])
    await savePortfolioData('9990', PORTFOLIO_ALIAS_TO_SUFFIX.analysisHistory, [])
    await savePortfolioData('9990', PORTFOLIO_ALIAS_TO_SUFFIX.dailyReport, null)

    await seedDemoinsiderIfNeeded()

    const holdings = readStorageValue(pfKey('9990', PORTFOLIO_ALIAS_TO_SUFFIX.holdings))
    const history = readStorageValue(pfKey('9990', PORTFOLIO_ALIAS_TO_SUFFIX.analysisHistory))
    const dailyReport = readStorageValue(pfKey('9990', PORTFOLIO_ALIAS_TO_SUFFIX.dailyReport))

    expect(holdings).toEqual([
      expect.objectContaining({
        code: '2489',
        qty: 100,
      }),
    ])
    expect(history).toHaveLength(2)
    expect(history.map((entry) => entry.analysisStage)).toEqual(['t1-confirmed', 't0-preliminary'])
    expect(dailyReport).toMatchObject({
      analysisStage: 't1-confirmed',
      analysisVersion: 2,
    })
  })
})

describe('lib/portfolioUtils.js registry holdings repair (#1526)', () => {
  it('preserves the exact PR #61 stale-demo fixture without inventing seed holdings', async () => {
    installStorage({
      [PORTFOLIOS_KEY]: [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-24' }],
      [pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)]: [
        { code: '2330', name: '台積電', qty: 1, cost: 900, price: 950, type: '股票' },
        { code: '2454', name: '聯發科', qty: 1, cost: 1000, price: 1000, type: '股票' },
      ],
    })

    const repaired = await repairPersistedHoldingsIfNeeded()

    const holdings = readStorageValue(pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.holdings))
    expect(repaired).toBe(1)
    expect(holdings).toHaveLength(2)
    expect(holdings).toMatchObject([
      { code: '2330', name: '台積電', qty: 1, cost: 900, price: 950, value: 950, pnl: 50 },
      { code: '2454', name: '聯發科', qty: 1, cost: 1000, price: 1000, value: 1000, pnl: 0 },
    ])
    // Historical arithmetic repair stays active and idempotent. PR #61 supplied no
    // provenance that could distinguish these records from legitimate user holdings.
    expect(await repairPersistedHoldingsIfNeeded()).toBe(0)
  })

  it.each([0, 1, 2, 3, 4, 20])(
    '#1526 keeps %i owner positions through repeated registry repair',
    async (count) => {
      const rows = Array.from({ length: count }, (_, index) => ({
        code: String(9000 + index),
        name: `持倉${index}`,
        qty: index + 1,
        cost: 100,
        price: 120,
        extension: { preserved: true },
      }))
      installStorage({
        [PORTFOLIOS_KEY]: [{ id: 'me', name: '我', isOwner: true }],
        [pfKey('me', 'holdings-v2')]: rows,
      })
      await ensurePortfolioRegistry()
      await ensurePortfolioRegistry()
      const stored = readStorageValue(pfKey('me', 'holdings-v2'))
      expect(stored).toHaveLength(count)
      expect(stored).toMatchObject(rows)
    }
  )

  it.each([null, true, [100]])(
    '#1526 retains small owner holdings with invalid cost %j and flags the missing cost',
    async (cost) => {
      installStorage({
        [PORTFOLIOS_KEY]: [{ id: 'me', name: '我', isOwner: true }],
        [pfKey('me', 'holdings-v2')]: [{ code: '2454', name: '聯發科', qty: 1, cost, price: 950 }],
      })
      await ensurePortfolioRegistry()
      const stored = readStorageValue(pfKey('me', 'holdings-v2'))
      expect(stored).toHaveLength(1)
      expect(stored[0]).toMatchObject({
        code: '2454',
        cost: null,
        pnl: null,
        integrityIssue: cost === true ? 'invalid-numeric-field' : 'missing-cost',
      })
    }
  )

  it('keeps an owner partial holding set when it already contains a canonical stock', async () => {
    installStorage({
      [PORTFOLIOS_KEY]: [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-24' }],
      [pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)]: [
        { code: '2308', name: '台達電', qty: 2, cost: 1287.5, price: 1440, type: '股票' },
      ],
    })

    await repairPersistedHoldingsIfNeeded()

    const holdings = readStorageValue(pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.holdings))
    expect(holdings).toHaveLength(1)
    expect(holdings[0]).toMatchObject({ code: '2308', name: '台達電' })
  })

  it('does not replace a small unrelated non-owner portfolio', async () => {
    installStorage({
      [PORTFOLIOS_KEY]: [
        { id: 'me', name: '我', isOwner: true, createdAt: '2026-04-24' },
        { id: 'p-demo', name: 'Demo', isOwner: false, createdAt: '2026-04-24' },
      ],
      [pfKey('p-demo', PORTFOLIO_ALIAS_TO_SUFFIX.holdings)]: [
        { code: '2330', name: '台積電', qty: 1, cost: 900, price: 950, type: '股票' },
      ],
    })

    await repairPersistedHoldingsIfNeeded()

    const holdings = readStorageValue(pfKey('p-demo', PORTFOLIO_ALIAS_TO_SUFFIX.holdings))
    expect(holdings).toHaveLength(1)
    expect(holdings[0]).toMatchObject({ code: '2330', name: '台積電' })
  })
})

describe('lib/portfolioUtils.js ensurePortfolioRegistry · view mode restore', () => {
  it.each([
    ['me', '{bad', 'invalid-json'],
    ['p-x', '{bad', 'invalid-json'],
    ['me', 'null', 'invalid-root'],
    ['me', '{}', 'invalid-root'],
    ['me', '[null]', 'invalid-row'],
    ['me', '[1]', 'invalid-row'],
  ])(
    'preserves failed raw holdings %s/%s through real boot repair',
    async (portfolioId, raw, errorCode) => {
      const key = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
      const storage = installStorage({
        [PORTFOLIOS_KEY]: [{ id: portfolioId, name: '壞資料合成' }],
      })
      storage.setItem(key, raw)
      storage.setItem.mockClear()
      await ensurePortfolioRegistry()
      expect(storage.getItem(key)).toBe(raw)
      expect(storage.setItem.mock.calls.filter(([writtenKey]) => writtenKey === key)).toEqual([])
      expect(await readFieldOutcome({ portfolioId, field: 'holdings' })).toMatchObject({
        status: 'failed',
        errorCode,
        value: undefined,
      })
    }
  )

  it.each(['me', 'seed-mixed-non-owner'])(
    'preserves mixed seed/user bytes through real registry repair for %s',
    async (portfolioId) => {
      const key = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
      const rows = [
        { code: '2330', name: '種子合成', qty: 5, cost: 100, price: 150, __seedFallback: true },
        { code: '9999', name: '使用者合成', qty: 3, cost: 50, price: 60 },
      ]
      const storage = installStorage({
        [PORTFOLIOS_KEY]: [{ id: portfolioId, name: '保留混合列', isOwner: portfolioId === 'me' }],
        [key]: rows,
      })
      const original = storage.getItem(key)

      await ensurePortfolioRegistry()
      const outcome = await readFieldOutcome({ portfolioId, field: 'holdings' })

      expect(storage.getItem(key)).toBe(original)
      expect(storage.setItem.mock.calls.filter(([writtenKey]) => writtenKey === key)).toEqual([])
      expect(outcome).toMatchObject({ status: 'failed', errorCode: 'seed-fallback', value: rows })
      expect(outcome.source).toBeNull()
    }
  )

  it('restores a persisted overview view mode on boot (does not force it back to portfolio)', async () => {
    // usePortfolioManagement.js:534 persists OVERVIEW_VIEW_MODE when the user enters the
    // "全部組合" overview. Boot must honor it, not wipe it back to single-portfolio.
    installStorage({ [VIEW_MODE_KEY]: OVERVIEW_VIEW_MODE })
    const result = await ensurePortfolioRegistry()
    expect(result.viewMode).toBe(OVERVIEW_VIEW_MODE)
    expect(JSON.parse(localStorage.getItem(VIEW_MODE_KEY))).toBe(OVERVIEW_VIEW_MODE)
  })

  it('keeps a persisted portfolio view mode', async () => {
    installStorage({ [VIEW_MODE_KEY]: PORTFOLIO_VIEW_MODE })
    const result = await ensurePortfolioRegistry()
    expect(result.viewMode).toBe(PORTFOLIO_VIEW_MODE)
  })

  it('normalizes a genuinely invalid persisted view mode back to portfolio', async () => {
    installStorage({ [VIEW_MODE_KEY]: 'garbage-mode' })
    const result = await ensurePortfolioRegistry()
    expect(result.viewMode).toBe(PORTFOLIO_VIEW_MODE)
    expect(JSON.parse(localStorage.getItem(VIEW_MODE_KEY))).toBe(PORTFOLIO_VIEW_MODE)
  })
})

describe('lib/portfolioUtils.js encrypted-first sidecar invalidation', () => {
  it('removes the stale sidecar only after writing the exact new plaintext value', async () => {
    const storage = installStorage()
    const notesKey = pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.portfolioNotes)
    const encryptedKey = `${notesKey}.encrypted`
    const nextNotes = { riskProfile: '穩健', customNotes: '新的筆記' }
    storage.setItem(encryptedKey, JSON.stringify({ old: true }))

    await savePortfolioData(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.portfolioNotes, nextNotes)

    expect(JSON.parse(storage.getItem(notesKey))).toEqual(nextNotes)
    expect(storage.getItem(encryptedKey)).toBeNull()
  })

  it('preserves the prior encrypted sidecar when the plaintext write fails', async () => {
    const notesKey = pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.portfolioNotes)
    const encryptedKey = `${notesKey}.encrypted`
    const storage = installStorage({
      [encryptedKey]: { old: true },
    })
    storage.setItem.mockImplementationOnce(() => {
      throw new Error('quota exceeded')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    await savePortfolioData(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.portfolioNotes, {
      riskProfile: '積極',
      customNotes: '寫不進去',
    })

    expect(JSON.parse(storage.getItem(encryptedKey))).toEqual({ old: true })
    expect(storage.removeItem).not.toHaveBeenCalledWith(encryptedKey)
  })

  it('warns without losing the plaintext write when encrypted sidecar removal fails', async () => {
    const storage = installStorage()
    const notesKey = pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.portfolioNotes)
    const encryptedKey = `${notesKey}.encrypted`
    const priorNotes = { riskProfile: '保守', customNotes: '舊的加密筆記' }
    const nextNotes = { riskProfile: '積極', customNotes: '新的明文筆記' }
    await writeEncryptedPortfolioField({
      storage,
      plainKey: notesKey,
      userIdentity: OWNER_PORTFOLIO_ID,
      value: priorNotes,
      removePlaintext: false,
    })
    storage.removeItem.mockImplementationOnce(() => {
      throw new Error('extension blocked removeItem')
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(
      savePortfolioData(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.portfolioNotes, nextNotes)
    ).resolves.toEqual(nextNotes)

    expect(JSON.parse(storage.getItem(notesKey))).toEqual(nextNotes)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`localStorage remove error for key "${encryptedKey}"`),
      expect.objectContaining({ message: 'extension blocked removeItem' })
    )
    expect(storage.getItem(encryptedKey)).toContain('"AES-GCM"')
    await expect(
      loadPortfolioData(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.portfolioNotes, null)
    ).resolves.toEqual(priorNotes)
  })
})

describe('R1 typed exports preserve legacy value-only callers', () => {
  it('legacy snapshot retains every field and default value while typed missing remains failed', async () => {
    const storage = installStorage()
    const pid = 'r1-non-owner'
    const legacy = await loadPortfolioSnapshot(pid)
    expect(legacy).toEqual({
      holdings: [],
      tradeLog: [],
      targets: {},
      fundamentals: {},
      watchlist: [],
      analystReports: {},
      reportRefreshMeta: {},
      holdingDossiers: [],
      newsEvents: [],
      analysisHistory: [],
      dailyReport: null,
      reversalConditions: {},
      strategyBrain: null,
      brainValidation: { version: 1, cases: [] },
      researchHistory: [],
      portfolioNotes: { riskProfile: '', preferences: '', customNotes: '' },
    })
    const typed = await loadPortfolioSnapshotReadings(pid, { storage })
    expect(typed.fields.holdings).toMatchObject({ status: 'failed', errorCode: 'missing' })
    expect(typed.fields.holdings.value).toBeUndefined()
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(storage.removeItem).not.toHaveBeenCalled()
    expect(await loadForPortfolio(pid, 'analysis-history-v1')).toEqual([])
  })

  it('keeps both legacy success setters on the real snapshot hook after a value-only load', async () => {
    installStorage()
    const snapshot = await loadPortfolioSnapshot('r1-non-owner')
    const setterNames = [
      'Holdings',
      'TradeLog',
      'Targets',
      'Fundamentals',
      'Watchlist',
      'AnalystReports',
      'ReportRefreshMeta',
      'HoldingDossiers',
      'NewsEvents',
      'AnalysisHistory',
      'ReversalConditions',
      'StrategyBrain',
      'BrainValidation',
      'ResearchHistory',
      'PortfolioNotes',
      'DailyReport',
      'AnalysisHistoryStatus',
      'ResearchHistoryStatus',
    ]
    const setters = Object.fromEntries(setterNames.map((name) => [`set${name}`, vi.fn()]))
    const normalizers = Object.fromEntries(
      [
        'AnalysisHistoryEntries',
        'FundamentalsStore',
        'Watchlist',
        'AnalystReportsStore',
        'ReportRefreshMeta',
        'HoldingDossiers',
        'NewsEvents',
        'StrategyBrain',
        'BrainValidationStore',
        'DailyReportEntry',
      ].map((name) => [`normalize${name}`, (value) => value])
    )
    const { result, unmount } = renderHook(() =>
      usePortfolioSnapshotRuntime({
        ...snapshot,
        ...setters,
        ...normalizers,
        ready: false,
        marketPriceCache: { prices: {} },
        applyMarketQuotesToHoldings: (rows) => rows,
        clonePortfolioNotes: () => ({ riskProfile: '', preferences: '', customNotes: '' }),
        loadPortfolioSnapshot,
        readSyncAt: () => 0,
        save: vi.fn(),
        savePortfolioData: vi.fn(),
        setCloudSync: vi.fn(),
        cloudSyncStateRef: { current: {} },
        portfolioSetterRef: { current: { setActivePortfolioId: vi.fn(), setViewMode: vi.fn() } },
      })
    )
    await act(async () => {
      expect(await result.current.loadPortfolio('r1-non-owner')).toEqual(snapshot)
    })
    expect(setters.setAnalysisHistoryStatus.mock.calls).toEqual([
      [{ status: 'success', message: '' }],
    ])
    expect(setters.setResearchHistoryStatus.mock.calls).toEqual([
      [{ status: 'success', message: '' }],
    ])
    expect(setters.setHoldings).toHaveBeenCalledWith([])
    unmount()
  })

  it('legacy raw plaintext stays value-only while typed validation rejects it without altering bytes', async () => {
    const storage = installStorage()
    const key = 'pf-r1-notes-v1'
    storage.setItem(key, 'raw text')
    storage.setItem.mockClear()
    expect(await loadPortfolioData('r1', 'notes-v1', {})).toBe('raw text')
    expect(
      await readFieldOutcome({ portfolioId: 'r1', field: 'portfolioNotes', storage })
    ).toMatchObject({ status: 'failed', errorCode: 'invalid-json' })
    expect(storage.getItem(key)).toBe('raw text')
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(storage.removeItem).not.toHaveBeenCalled()
  })

  it('legacy JSON/storage errors still use the exact supplied fallback', async () => {
    const storage = installStorage()
    const fallback = { marker: 'legacy-fallback' }
    storage.setItem('bad-json', '{bad')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    warn.mockClear()
    try {
      expect(await load('bad-json', fallback)).toBe(fallback)
      storage.getItem.mockImplementation(() => {
        throw new Error('blocked')
      })
      expect(await load('blocked', fallback)).toBe(fallback)
      expect(warn).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
    }
  })
  it('preserves the explicit tracked-stocks opt-out through registry normalization and reload', async () => {
    installStorage()
    const registry = [
      { id: 'me', name: '我', isOwner: true, createdAt: '2026-04-24' },
      { id: 'p-custom', name: '示範乙', trackedStocksLocalOnly: true, createdAt: '2026-04-24' },
      { id: 'p-legacy', name: '舊示範乙改名', createdAt: '2026-04-24' },
    ]
    const normalized = normalizePortfolios(registry)
    expect(normalized.find(({ id }) => id === 'p-custom').trackedStocksLocalOnly).toBe(true)
    expect(normalized.find(({ id }) => id === 'p-legacy')).not.toHaveProperty(
      'trackedStocksLocalOnly'
    )
    localStorage.setItem(PORTFOLIOS_KEY, JSON.stringify(normalized))
    const reloaded = await ensurePortfolioRegistry()
    expect(reloaded.portfolios).toEqual(normalized)
    localStorage.setItem(pfKey('p-custom', 'holdings-v2'), JSON.stringify([]))
    const exported = await collectPortfolioBackupStorageForExport()
    const imported = normalizeBackupStorage(JSON.parse(JSON.stringify(exported)))
    expect(buildPortfoliosFromStorage(imported).find(({ id }) => id === 'p-custom')).toMatchObject({
      name: '示範乙',
      trackedStocksLocalOnly: true,
    })
  })
})
