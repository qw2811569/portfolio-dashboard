// @vitest-environment jsdom
import { JSDOM } from 'jsdom'
import { useState, useSyncExternalStore } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTargetReportStore, projectTargetConflicts } from '../../src/lib/targetReportMerge.js'
import {
  savePortfolioData,
  loadPortfolioData,
  persistTargetSnapshot,
  loadPortfolioSnapshot,
} from '../../src/lib/portfolioUtils.js'
import { usePortfolioDossierActions } from '../../src/hooks/usePortfolioDossierActions.js'
import { usePortfolioPersistence } from '../../src/hooks/usePortfolioPersistence.js'
import { computeTargetConsensus } from '../../src/lib/targetConsensus.js'
import { useLocalBackupWorkflow } from '../../src/hooks/useLocalBackupWorkflow.js'
import { CURRENT_SCHEMA_VERSION } from '../../src/constants.js'
import { usePortfolioSnapshotRuntime } from '../../src/hooks/usePortfolioSnapshotRuntime.js'
import { usePortfolioReadingsRuntime } from '../../src/hooks/usePortfolioReadingsRuntime.js'
import { useBackupImportPause } from '../../src/hooks/useBackupImportPause.js'
const row = (
  target = 120,
  { firm = 'Firm A', sourceUrl = 'https://example.test/report' } = {}
) => ({
  code: 'SYNTH',
  firm,
  target,
  date: '2026-10-09',
  sourceUrl,
  provenance: {
    evidenceKind: 'owner-attested',
    ingestionChannel: 'owner-form',
    attestedBy: 'owner',
    attestationId: 'fixture',
    binding: {
      code: 'SYNTH',
      firm,
      target,
      reportDate: '2026-10-09',
      source: sourceUrl,
    },
  },
})
const props = {
  readSyncAt: () => 0,
  writeSyncAt: () => {},
  activePortfolioId: 'pr2-fixture',
  canPersistPortfolioData: true,
  canUseCloud: false,
  cloudSaveTimersRef: { current: {} },
  cloudSyncStateRef: { current: {} },
  savePortfolioData,
}
let storageWindow
beforeEach(() => {
  vi.unstubAllGlobals()
  storageWindow = new JSDOM('', { url: 'https://portfolio.example.test/' }).window
  vi.stubGlobal('localStorage', storageWindow.localStorage)
})
afterEach(() => {
  storageWindow.close()
  vi.unstubAllGlobals()
})
describe('target persistence actual local transport', () => {
  it('conflict rejection survives save -> reload -> snapshot hydrate -> consensus', async () => {
    const store = createTargetReportStore({ SYNTH: { reports: [row()] } }, 'pr2-fixture')
    const conflict = store.commitBatch([row(140)])
    const { result } = renderHook(() => usePortfolioPersistence({ ...props, targetStore: store }))
    let receipt
    await act(async () => {
      receipt = await result.current.persistTargetTransaction(conflict)
    })
    expect(receipt).toMatchObject({
      status: 'conflict',
      committedCount: 0,
      persistedCount: 0,
      conflictPersistenceStatus: 'saved',
      transactionId: conflict.transactionId,
    })
    const disk = await loadPortfolioData('pr2-fixture', 'targets-v1', null)
    const fresh = createTargetReportStore()
    const noop = () => {}
    const hydrate = renderHook(() =>
      usePortfolioSnapshotRuntime({
        setTargets: fresh.setState,
        setHoldings: noop,
        setTradeLog: noop,
        setFundamentals: noop,
        setWatchlist: noop,
        setAnalystReports: noop,
        setReportRefreshMeta: noop,
        setHoldingDossiers: noop,
        setNewsEvents: noop,
        setAnalysisHistory: noop,
        setAnalysisHistoryStatus: noop,
        setReversalConditions: noop,
        setStrategyBrain: noop,
        setBrainValidation: noop,
        setResearchHistory: noop,
        setResearchHistoryStatus: noop,
        setPortfolioNotes: noop,
        setDailyReport: noop,
        normalizeAnalysisHistoryEntries: (v) => v || [],
        applyMarketQuotesToHoldings: (v) => v,
        normalizeFundamentalsStore: (v) => v,
        normalizeWatchlist: (v) => v,
        normalizeAnalystReportsStore: (v) => v,
        normalizeReportRefreshMeta: (v) => v,
        normalizeHoldingDossiers: (v) => v,
        normalizeNewsEvents: (v) => v,
        normalizeStrategyBrain: (v) => v,
        normalizeBrainValidationStore: (v) => v,
        normalizeDailyReportEntry: (v) => v,
        clonePortfolioNotes: () => ({}),
      })
    )
    act(() => hydrate.result.current.applyPortfolioSnapshot({ targets: disk }))
    expect(fresh.getState().SYNTH.reports.map((r) => r.target)).toEqual([120])
    expect(fresh.getState().SYNTH.targetConflicts).toHaveLength(1)
    expect(fresh.getState().SYNTH.targetConflicts[0].observations.map((r) => r.target)).toEqual([
      120, 140,
    ])
    const dossier = projectTargetConflicts(
      { code: 'SYNTH', targets: fresh.getState().SYNTH.reports },
      fresh.getState().SYNTH
    )
    expect(computeTargetConsensus({ ...dossier, today: '2026-10-11' })).toBeNull()
  })
  it('readback mismatch and no-op save never count persisted; unchanged retries durable write', async () => {
    const store = createTargetReportStore({}, 'pr2-fixture')
    const first = store.commitBatch([row()])
    const noWrite = vi.fn(async () => first.nextState)
    const { result, rerender } = renderHook(
      (saveImpl) => usePortfolioPersistence({ ...props, savePortfolioData: saveImpl }),
      { initialProps: noWrite }
    )
    expect(await result.current.persistTargetTransaction(first)).toMatchObject({
      persistenceStatus: 'failed',
      persistedCount: 0,
    })
    rerender(savePortfolioData)
    const unchanged = store.commitBatch([row()])
    expect(unchanged.status).toBe('unchanged')
    expect(await result.current.persistTargetTransaction(unchanged)).toMatchObject({
      persistenceStatus: 'saved',
      persistedCount: 1,
      transactionId: unchanged.transactionId,
    })
    expect(
      (await loadPortfolioData('pr2-fixture', 'targets-v1', null)).SYNTH.targetTransactionId
    ).toBe(unchanged.transactionId)
    await expect(
      persistTargetSnapshot('pr2-fixture', first.nextState, {
        saveImpl: async () => {},
        loadImpl: async () => ({}),
      })
    ).rejects.toThrow('TARGET_READBACK_MISMATCH')
  })
  it('serializes two transactions so each readback proves its own stamped state', async () => {
    const store = createTargetReportStore({}, 'pr2-fixture')
    const first = store.commitBatch([row()])
    const second = store.commitBatch([{ ...row(), firm: 'Firm B' }])
    const { result } = renderHook(() => usePortfolioPersistence(props))
    const receipts = await Promise.all([
      result.current.persistTargetTransaction(first),
      result.current.persistTargetTransaction(second),
    ])
    expect(receipts.map((r) => r.transactionId)).toEqual([
      first.transactionId,
      second.transactionId,
    ])
    expect(receipts.every((r) => r.persistenceStatus === 'saved')).toBe(true)
    expect((await loadPortfolioData('pr2-fixture', 'targets-v1', null)).SYNTH.reports).toHaveLength(
      2
    )
  })
})

it('a delayed snapshot read cannot replace a newer committed target or its conflict ledger', async () => {
  const store = createTargetReportStore({}, 'pr2-fixture')
  let resolve
  const setters = Object.fromEntries(
    [
      'Holdings',
      'TradeLog',
      'Fundamentals',
      'Watchlist',
      'AnalystReports',
      'ReportRefreshMeta',
      'HoldingDossiers',
      'NewsEvents',
      'AnalysisHistory',
      'AnalysisHistoryStatus',
      'ReversalConditions',
      'StrategyBrain',
      'BrainValidation',
      'ResearchHistory',
      'ResearchHistoryStatus',
      'PortfolioNotes',
      'DailyReport',
    ].map((field) => [`set${field}`, () => {}])
  )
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
    ].map((field) => [`normalize${field}`, (v) => v])
  )
  const { result } = renderHook(() =>
    usePortfolioSnapshotRuntime({
      ...setters,
      ...normalizers,
      targetStore: store,
      setTargets: store.setState,
      applyMarketQuotesToHoldings: (v) => v,
      clonePortfolioNotes: () => ({}),
      loadPortfolioSnapshot: () =>
        new Promise((r) => {
          resolve = r
        }),
    })
  )
  const pending = result.current.readPortfolioSnapshot('pr2-fixture')
  store.commitBatch([row()])
  store.commitBatch([row(140)])
  resolve({ targets: {} })
  const snapshot = await pending
  act(() => result.current.applyPortfolioSnapshot(snapshot))
  expect(store.getState()).toHaveProperty('SYNTH')
  expect(store.getState().SYNTH.reports.map((r) => r.target)).toEqual([120])
  expect(store.getState().SYNTH.targetConflicts).toHaveLength(1)
})

const switchRow = (code, firm, target) => ({
  code,
  firm,
  target,
  date: '2026-10-01',
  sourceUrl: `https://example.test/${code}/${firm}`,
})
it('switch A to B during A refresh preserves B state and B disk and rejects the post-apply old callback', async () => {
  const store = createTargetReportStore(
    { AAA: { reports: [switchRow('AAA', 'Firm A', 100)] } },
    'pf-A'
  )
  const aTargets = structuredClone(store.getState())
  await savePortfolioData('pf-A', 'targets-v1', aTargets)
  const bTargets = { BBB: { reports: [switchRow('BBB', 'Firm B', 50)] } }
  await savePortfolioData('pf-B', 'targets-v1', bTargets)
  let resolveRead
  const noop = () => {}
  const setters = Object.fromEntries(
    [
      'Holdings',
      'TradeLog',
      'Fundamentals',
      'Watchlist',
      'AnalystReports',
      'ReportRefreshMeta',
      'HoldingDossiers',
      'NewsEvents',
      'AnalysisHistory',
      'AnalysisHistoryStatus',
      'ReversalConditions',
      'StrategyBrain',
      'BrainValidation',
      'ResearchHistory',
      'ResearchHistoryStatus',
      'PortfolioNotes',
      'DailyReport',
    ].map((f) => [`set${f}`, noop])
  )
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
    ].map((f) => [`normalize${f}`, (v) => v])
  )
  const setActive = vi.fn()
  const { result } = renderHook(() =>
    usePortfolioSnapshotRuntime({
      ...setters,
      ...normalizers,
      targetStore: store,
      setTargets: store.setState,
      applyMarketQuotesToHoldings: (v) => v,
      clonePortfolioNotes: () => ({}),
      cloudSyncStateRef: { current: {} },
      setCloudSync: noop,
      readSyncAt: () => 0,
      portfolioSetterRef: { current: { setActivePortfolioId: setActive, setViewMode: noop } },
      loadPortfolioSnapshot: async (pid) => {
        await new Promise((r) => {
          resolveRead = r
        })
        return { targets: await loadPortfolioData(pid, 'targets-v1', null) }
      },
    })
  )
  const oldAction = renderHook(() =>
    usePortfolioDossierActions({ targetStore: store, activePortfolioId: 'pf-A' })
  )
  let pending
  act(() => {
    pending = result.current.loadPortfolio('pf-B')
  })
  // A's in-flight refresh commits while B's snapshot read is pending.
  const aTransaction = store.commitBatch([switchRow('AAA', 'Firm C', 120)], { portfolioId: 'pf-A' })
  resolveRead()
  await act(async () => {
    await pending
  })
  expect(setActive).toHaveBeenCalledWith('pf-B')
  expect(store.getIdentity().pid).toBe('pf-B')
  expect(store.getState()).toEqual(bTargets)
  const before = store.getState()
  const rejected = oldAction.result.current.upsertTargetReport(switchRow('AAA', 'Firm C', 130))
  expect(rejected).toMatchObject({
    status: 'stale-portfolio',
    portfolioId: 'pf-A',
    committedCount: 0,
  })
  expect(store.getState()).toBe(before)

  // Switch finished: persistence effect for B now runs with whatever the store holds.
  const persist = renderHook(() =>
    usePortfolioPersistence({
      readSyncAt: () => 0,
      writeSyncAt: () => {},
      activePortfolioId: 'pf-B',
      canPersistPortfolioData: true,
      canUseCloud: false,
      cloudSaveTimersRef: { current: {} },
      cloudSyncStateRef: { current: {} },
      savePortfolioData,
      targetStore: store,
      targets: store.getState(),
    })
  )
  await act(async () => {
    // The A transaction completed before hydrate; its durable destination remains A.
    const receipt = await persist.result.current.persistTargetTransaction(aTransaction)
    expect(receipt).toMatchObject({ portfolioId: 'pf-A', persistenceStatus: 'saved' })
  })
  await waitFor(async () => {
    expect(await loadPortfolioData('pf-B', 'targets-v1', null)).toEqual(bTargets)
  })
  expect(
    (await loadPortfolioData('pf-A', 'targets-v1', null)).AAA.reports.map((r) => r.target)
  ).toEqual([100, 120])
  expect(await loadPortfolioData('pf-B', 'targets-v1', null)).toEqual(bTargets)
  persist.unmount()
  oldAction.unmount()
})

it('persistence skips mismatched active/store effect and routes transactions by their own pid', async () => {
  const bTargets = { BBB: { reports: [switchRow('BBB', 'Firm B', 50)] } }
  const aTargets = { AAA: { reports: [switchRow('AAA', 'Firm A', 100)] } }
  await savePortfolioData('pf-A', 'targets-v1', aTargets)
  await savePortfolioData('pf-B', 'targets-v1', bTargets)
  const store = createTargetReportStore(bTargets, 'pf-B')
  const persist = renderHook(() =>
    usePortfolioPersistence({
      ...props,
      activePortfolioId: 'pf-A',
      targetStore: store,
      targets: store.getState(),
    })
  )
  const transaction = store.commitBatch([switchRow('BBB', 'Firm C', 70)], { portfolioId: 'pf-B' })
  await act(async () => {
    expect(await persist.result.current.persistTargetTransaction(transaction)).toMatchObject({
      portfolioId: 'pf-B',
      persistenceStatus: 'saved',
    })
  })
  expect(await loadPortfolioData('pf-A', 'targets-v1', null)).toEqual(aTargets)
  expect(
    (await loadPortfolioData('pf-B', 'targets-v1', null)).BBB.reports.map((r) => r.target)
  ).toEqual([50, 70])
  persist.unmount()
})

function snapshotOptions(store) {
  const noop = () => {}
  return {
    ...Object.fromEntries(
      [
        'Holdings',
        'TradeLog',
        'Fundamentals',
        'Watchlist',
        'AnalystReports',
        'ReportRefreshMeta',
        'HoldingDossiers',
        'NewsEvents',
        'AnalysisHistory',
        'AnalysisHistoryStatus',
        'ReversalConditions',
        'StrategyBrain',
        'BrainValidation',
        'ResearchHistory',
        'ResearchHistoryStatus',
        'PortfolioNotes',
        'DailyReport',
      ].map((name) => [`set${name}`, noop])
    ),
    ...Object.fromEntries(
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
    ),
    targetStore: store,
    setTargets: store.setState,
    applyMarketQuotesToHoldings: (value) => value,
    clonePortfolioNotes: () => ({}),
    loadPortfolioSnapshot,
  }
}

it.each(['pf-B', 'pf-A'])(
  'real backup import into %s binds store, commits and persists by transaction pid; rejects the late old action',
  async (nextPid) => {
    expect(localStorage).toBeInstanceOf(storageWindow.Storage)
    const aTargets = { AAA: { reports: [switchRow('AAA', 'Firm A', 100)] } }
    const bTargets = { BBB: { reports: [switchRow('BBB', 'Firm B', 50)] } }
    await savePortfolioData('pf-A', 'targets-v1', aTargets)
    await savePortfolioData('pf-B', 'targets-v1', bTargets)
    const store = createTargetReportStore(aTargets, 'pf-A')
    const flashSaved = vi.fn()
    const { result, unmount } = renderHook(() => {
      const [activePortfolioId, setActivePortfolioId] = useState('pf-A')
      const targets = useSyncExternalStore(store.subscribe, store.getState, store.getState)
      // #1387: import commits only through the owner reader under the import pause.
      const readingsOwner = usePortfolioReadingsRuntime().owner
      const [pendingEditsRef] = useState(() => ({ current: new Map() }))
      const importPause = useBackupImportPause(pendingEditsRef).controller
      const snapshot = usePortfolioSnapshotRuntime({ ...snapshotOptions(store), readingsOwner })
      const persistence = usePortfolioPersistence({
        ...props,
        activePortfolioId,
        targetStore: store,
        targets,
      })
      const actions = usePortfolioDossierActions({
        targetStore: store,
        activePortfolioId,
        persistTargetTransaction: persistence.persistTargetTransaction,
      })
      const backup = useLocalBackupWorkflow({
        activePortfolioId,
        setActivePortfolioId,
        applyPortfolioSnapshot: snapshot.applyPortfolioSnapshot,
        requestConfirmation: async () => true,
        flashSaved,
        readingsOwner,
        readPortfolioSnapshot: snapshot.readPortfolioSnapshot,
        importPause,
      })
      return { ...actions, ...backup, activePortfolioId }
    })
    const oldUpsert = result.current.upsertTargetReport
    const payload = {
      version: 1,
      app: 'portfolio-dashboard',
      storage: {
        'pf-schema-version': CURRENT_SCHEMA_VERSION,
        'pf-portfolios-v1': [
          { id: 'me', name: 'Owner' },
          { id: 'pf-A', name: 'A' },
          { id: 'pf-B', name: 'B' },
        ],
        'pf-active-portfolio-v1': nextPid,
        'pf-pf-A-targets-v1': aTargets,
        'pf-pf-B-targets-v1': bTargets,
      },
    }
    await act(async () =>
      result.current.importLocalBackup({
        target: {
          value: 'backup',
          files: [
            {
              name: 'synthetic.json',
              size: 1024,
              text: async () => JSON.stringify(payload),
            },
          ],
        },
      })
    )
    expect(result.current.activePortfolioId).toBe(nextPid)
    expect(store.getIdentity().pid).toBe(nextPid)
    expect(store.getState()).toEqual(nextPid === 'pf-B' ? bTargets : aTargets)
    const aDisk = localStorage.getItem('pf-pf-A-targets-v1')
    const before = store.getState()
    if (nextPid === 'pf-B') {
      const late = oldUpsert(switchRow('AAA', 'Late A', 130))
      expect(late).toMatchObject({
        status: 'stale-portfolio',
        committedCount: 0,
        portfolioId: 'pf-A',
      })
      await act(async () => {
        await late.persistence
      })
      expect(store.getState()).toBe(before)
      expect(localStorage.getItem('pf-pf-A-targets-v1')).toBe(aDisk)
    }
    const code = nextPid === 'pf-B' ? 'BBB' : 'AAA'
    const transaction = result.current.upsertTargetReport(switchRow(code, 'New firm', 80))
    expect(transaction).toMatchObject({ status: 'saved', portfolioId: nextPid, committedCount: 1 })
    await act(async () =>
      expect(await transaction.persistence).toMatchObject({
        persistenceStatus: 'saved',
        portfolioId: nextPid,
        transactionId: transaction.transactionId,
      })
    )
    const disk = await loadPortfolioData(nextPid, 'targets-v1', null)
    expect(disk[code].reports.map((r) => r.firm)).toEqual([
      nextPid === 'pf-B' ? 'Firm B' : 'Firm A',
      'New firm',
    ])
    if (nextPid === 'pf-B') expect(localStorage.getItem('pf-pf-A-targets-v1')).toBe(aDisk)
    expect(flashSaved.mock.calls.at(-1)[0]).toContain('匯入')
    expect(flashSaved.mock.calls.at(-1)[0]).toContain('已匯入')
    unmount()
  }
)

it.each([undefined, null, ''])(
  'a snapshot missing a valid pid (%s) fails before any setter',
  (portfolioId) => {
    const initial = { AAA: { reports: [switchRow('AAA', 'Firm A', 100)] } }
    const store = createTargetReportStore(initial, 'pf-A')
    const setHoldings = vi.fn()
    const { result, unmount } = renderHook(() =>
      usePortfolioSnapshotRuntime({
        ...snapshotOptions(store),
        setHoldings,
      })
    )
    expect(() => result.current.applyPortfolioSnapshot({ portfolioId, targets: {} })).toThrow(
      'portfolioId'
    )
    expect(setHoldings).not.toHaveBeenCalled()
    expect(store.getIdentity().pid).toBe('pf-A')
    expect(store.getState()).toBe(initial)
    unmount()
  }
)

it('syndication conflict ledger survives native storage reload and releases B only on retry', async () => {
  const store = createTargetReportStore({}, 'pr2-fixture')
  const { result, unmount } = renderHook(() =>
    usePortfolioPersistence({ ...props, targetStore: store })
  )
  const history = [row(), row(140, { sourceUrl: 'https://example.test/conflicting' })]
  const persist = async (transaction) => {
    let receipt
    await act(async () => {
      receipt = await result.current.persistTargetTransaction(transaction)
    })
    expect(receipt.persistenceStatus).toBe('saved')
    const disk = await loadPortfolioData('pr2-fixture', 'targets-v1', null)
    store.hydrate('pr2-fixture', disk)
    return { receipt, disk }
  }
  await persist(store.commitBatch(history))
  const batch = [
    row(120, { sourceUrl: 'https://example.test/syndicated' }),
    row(160, { firm: 'Firm B' }),
  ]
  const first = await persist(store.commitBatch(batch))
  expect(first.receipt).toMatchObject({
    status: 'conflict',
    committedCount: 0,
    persistedCount: 0,
    conflictPersistenceStatus: 'saved',
  })
  expect(first.disk.SYNTH.reports).toBeUndefined()
  expect(
    first.disk.SYNTH.targetConflicts[0].observations.map((report) => report.sourceUrl)
  ).toEqual([
    'https://example.test/report',
    'https://example.test/conflicting',
    'https://example.test/syndicated',
  ])
  const retry = await persist(store.commitBatch(batch))
  expect(retry.receipt).toMatchObject({ status: 'saved', committedCount: 1, persistedCount: 2 })
  expect(retry.disk.SYNTH.reports.map((report) => report.firm)).toEqual(['Firm B'])
  const third = await persist(store.commitBatch(batch))
  expect(third.receipt).toMatchObject({ status: 'unchanged', committedCount: 0 })
  expect(third.disk.SYNTH.reports.map((report) => report.firm)).toEqual(['Firm B'])
  unmount()
})
