// @vitest-environment jsdom
import { useState } from 'react'
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePortfolioPersistence } from '../../src/hooks/usePortfolioPersistence.js'
import {
  __resetHoldingsCloudSyncRuntimeForTests,
  createCleanHoldingsSyncMeta,
  readHoldingsSyncMeta,
  stableHashHoldingsForCloudSync,
  writeHoldingsSyncMeta,
} from '../../src/lib/holdingsSync.js'
import { __resetPortfolioRealtimeSyncForTests } from '../../src/lib/portfolioRealtimeSync.js'
import {
  createPersonalTargetOrigin,
  hasPersonalTargetOrigin,
  mergeHoldingsTargetOrigin,
} from '../../src/lib/targetProvenance.js'

function createPersistenceProps(overrides = {}) {
  return {
    activePortfolioId: 'me',
    canPersistPortfolioData: true,
    canUseCloud: false,
    tab: 'holdings',
    holdings: null,
    tradeLog: null,
    targets: null,
    fundamentals: null,
    watchlist: null,
    analystReports: null,
    reportRefreshMeta: null,
    holdingDossiers: [],
    newsEvents: null,
    analysisHistory: null,
    dailyReport: null,
    reversalConditions: null,
    strategyBrain: null,
    brainValidation: null,
    researchHistory: null,
    portfolioNotes: null,
    marketPriceCache: { prices: {} },
    marketPriceSync: null,
    setHoldingDossiers: vi.fn(),
    setAnalysisHistory: vi.fn(),
    setAnalysisHistoryStatus: vi.fn(),
    setDailyReport: vi.fn(),
    setResearchHistory: vi.fn(),
    setResearchHistoryStatus: vi.fn(),
    setHoldings: vi.fn(),
    setHoldingsSyncConflict: vi.fn(),
    setSaved: vi.fn(),
    cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
    cloudSaveTimersRef: { current: {} },
    normalizeHoldings: vi.fn((rows) => rows),
    savePortfolioData: vi.fn(),
    buildHoldingDossiers: vi.fn(() => []),
    applyMarketQuotesToHoldings: vi.fn((rows) => rows),
    normalizeHoldingDossiers: vi.fn((rows) => rows || []),
    normalizeAnalysisHistoryEntries: vi.fn((rows) => rows),
    normalizeDailyReportEntry: vi.fn((row) => row),
    readSyncAt: vi.fn().mockReturnValue(0),
    writeSyncAt: vi.fn(),
    ...overrides,
  }
}

const snapshotRows = (rows) =>
  (rows || []).map((row) => ({
    code: row.code,
    qty: row.qty,
    price: row.price,
    targetPrice: row.targetPrice,
    mine: hasPersonalTargetOrigin(row, row.code),
  }))

async function flush() {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve()
  }
}

async function runOverwriteScenario(during, { hostOrigin = true } = {}) {
  __resetHoldingsCloudSyncRuntimeForTests()
  __resetPortfolioRealtimeSyncForTests()
  const store = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    key: (i) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
    clear: () => store.clear(),
  })

  const start = [
    { code: '9901', name: '甲乙丙一號', qty: 1000, cost: 90, price: 100, targetPrice: 120 },
    { code: '9902', name: '甲乙丙二號', qty: 2000, cost: 40, price: 45, targetPrice: 50 },
  ]
  const host = [
    {
      ...start[0],
      qty: 3000,
      ...(hostOrigin ? { targetOrigin: createPersonalTargetOrigin('9901', 120) } : {}),
    },
    { ...start[1] },
  ]

  writeHoldingsSyncMeta('me', {
    ...createCleanHoldingsSyncMeta('v1', start),
    dirty: true,
    conflict: {
      kind: 'concurrent',
      cloudVersion: 'v2',
      cloudFingerprint: stableHashHoldingsForCloudSync(host),
      detectedAt: '2026-12-30T00:00:00.000Z',
    },
  })

  let openGate
  const gate = new Promise((resolve) => {
    openGate = resolve
  })
  const sent = []
  let saveCalls = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init) => {
      if (String(url) !== '/api/brain') {
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      }
      const body = JSON.parse(init.body)
      if (body.action === 'load-holdings') {
        return { ok: true, status: 200, json: async () => ({ holdings: host, version: 'v2' }) }
      }
      if (body.action === 'save-holdings') {
        saveCalls += 1
        sent.push(snapshotRows(body.data))
        if (saveCalls === 1) await gate
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, version: saveCalls === 1 ? 'v3' : 'v4' }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    })
  )

  const props = createPersistenceProps({
    cloudSyncStateRef: { current: { enabled: true, syncedAt: 0 } },
    canUseCloud: true,
    savePortfolioData: vi.fn(async (pid, suffix, value) => {
      store.set(`pf-${pid}-${suffix}`, JSON.stringify(value))
    }),
  })

  const { result, unmount } = renderHook(() => {
    const [holdings, setHoldings] = useState(start)
    return {
      holdings,
      setHoldings,
      p: usePortfolioPersistence({ ...props, holdings, setHoldings }),
    }
  })

  await act(async () => {
    await flush()
  })

  let overwritePromise
  await act(async () => {
    overwritePromise = result.current.p.overwriteCloudWithLocal()
    await flush()
  })

  await act(async () => {
    result.current.setHoldings(during)
    await flush()
  })

  let outcome
  await act(async () => {
    openGate()
    outcome = await overwritePromise
    await flush()
  })

  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await flush()
  })

  const summary = {
    screen: snapshotRows(result.current.holdings),
    persisted: snapshotRows(JSON.parse(store.get('pf-me-holdings-v2') || 'null')),
    sent,
    status: outcome?.status,
    conflict: readHoldingsSyncMeta('me')?.conflict ?? null,
  }
  unmount()
  return summary
}

afterEach(() => {
  __resetHoldingsCloudSyncRuntimeForTests()
  __resetPortfolioRealtimeSyncForTests()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('overwriteCloudWithLocal targetOrigin merge and code-casing normalization (C1/C3)', () => {
  it('keeps newer prices while merging cloud targetOrigin on overwriteCloudWithLocal reply', async () => {
    const res = await runOverwriteScenario((rows) =>
      rows.map((row) => ({ ...row, price: row.price + 5 }))
    )
    expect(res.screen).toEqual([
      { code: '9901', qty: 1000, price: 105, targetPrice: 120, mine: true },
      { code: '9902', qty: 2000, price: 50, targetPrice: 50, mine: false },
    ])
    expect(res.persisted).toEqual(res.screen)
    expect(res.conflict).toBeNull()
  }, 30000)

  it('preserves local 這是我設的 click while merging cloud targetOrigin on another stock', async () => {
    const res = await runOverwriteScenario((rows) =>
      rows.map((row) =>
        row.code === '9902' ? { ...row, targetOrigin: createPersonalTargetOrigin('9902', 50) } : row
      )
    )
    expect(res.screen).toEqual([
      { code: '9901', qty: 1000, price: 100, targetPrice: 120, mine: true },
      { code: '9902', qty: 2000, price: 45, targetPrice: 50, mine: true },
    ])
    expect(res.persisted).toEqual(res.screen)
  }, 30000)

  it('merges cloud targetOrigin into newer trade holdings BEFORE re-sending to cloud', async () => {
    const res = await runOverwriteScenario((rows) =>
      rows.map((row) => (row.code === '9902' ? { ...row, qty: 2500 } : row))
    )
    expect(res.screen).toEqual([
      { code: '9901', qty: 1000, price: 100, targetPrice: 120, mine: true },
      { code: '9902', qty: 2500, price: 45, targetPrice: 50, mine: false },
    ])
    expect(res.persisted).toEqual(res.screen)
    expect(res.sent.length).toBeGreaterThanOrEqual(2)
    expect(res.sent[res.sent.length - 1]).toEqual([
      { code: '9901', qty: 1000, price: 100, targetPrice: 120, mine: true },
      { code: '9902', qty: 2500, price: 45, targetPrice: 50, mine: false },
    ])
  }, 30000)

  it('keeps newer prices and mints no targetOrigin when cloud lacks targetOrigin', async () => {
    const res = await runOverwriteScenario(
      (rows) => rows.map((row) => ({ ...row, price: row.price + 5 })),
      { hostOrigin: false }
    )
    expect(res.screen).toEqual([
      { code: '9901', qty: 1000, price: 105, targetPrice: 120, mine: false },
      { code: '9902', qty: 2000, price: 50, targetPrice: 50, mine: false },
    ])
  }, 30000)

  it('C3: normalizes copied targetOrigin.code to destination row casing and stays idempotent', () => {
    const fallback = [
      {
        code: '00637l',
        targetPrice: 18,
        targetOrigin: createPersonalTargetOrigin('00637l', 18),
      },
    ]
    const incoming = [{ code: '00637L', targetPrice: 18 }]
    const first = mergeHoldingsTargetOrigin(incoming, fallback)
    expect(first).not.toBe(incoming)
    expect(first[0].targetOrigin.code).toBe('00637L')
    expect(hasPersonalTargetOrigin(first[0], '00637L')).toBe(true)

    const second = mergeHoldingsTargetOrigin(first, fallback)
    expect(second).toBe(first)
  })
})
