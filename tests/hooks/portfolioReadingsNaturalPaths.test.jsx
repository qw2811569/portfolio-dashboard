import { act, renderHook, waitFor } from '@testing-library/react'
import { StrictMode, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { JSDOM } from 'jsdom'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PORTFOLIO_STORAGE_FIELDS } from '../../src/constants.js'
import { APP_RUNTIME_CORE_LIFECYCLE_HELPERS } from '../../src/hooks/useAppRuntimeHelperCatalog.js'
import { useAppRuntimeCoreLifecycle } from '../../src/hooks/useAppRuntimeCoreLifecycle.js'
import { readFieldOutcome } from '../../src/lib/portfolioReadings.js'
import { loadPortfolioSnapshot } from '../../src/lib/portfolioUtils.js'
import { writeEncryptedPortfolioField } from '../../src/lib/localStorageCrypto.js'
import { __resetPortfolioRealtimeSyncForTests } from '../../src/lib/portfolioRealtimeSync.js'

const boundary = vi.hoisted(() => ({
  market: { marketPriceCache: null, marketPriceSync: null },
  noop: () => {},
}))
vi.mock('../../src/hooks/useMarketData.js', () => ({ useMarketData: () => boundary.market }))
vi.mock('../../src/hooks/useAutoEventCalendar.js', () => ({
  useAutoEventCalendar: () => ({ fetchAutoEvents: boundary.noop }),
}))
vi.mock('../../src/hooks/useDeferredAutoEventsFetch.js', () => ({
  useDeferredAutoEventsFetch: () => {},
}))
vi.mock('../../src/hooks/useTrackedStocksSync.js', () => ({ useTrackedStocksSync: () => {} }))
vi.mock('../../src/hooks/useWatchlistStorageSync.js', () => ({ useWatchlistStorageSync: () => {} }))
vi.mock('../../src/hooks/useEventLifecycleSync.js', () => ({ useEventLifecycleSync: () => {} }))
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((a, b) => {
    resolve = a
    reject = b
  })
  return { promise, resolve, reject }
}
const response = (data, ok = true, status = 200) => ({ ok, status, json: async () => data })

function useHarness(helpers, tab = 'holdings', observation = null) {
  const [state, setState] = useState(() => ({
    ...Object.fromEntries(PORTFOLIO_STORAGE_FIELDS.map((f) => [f.alias, f.emptyFallback()])),
    ready: false,
    tab,
    brainValidation: {},
    analysisHistoryStatus: { status: 'idle' },
    researchHistoryStatus: { status: 'idle' },
  }))
  const setters = useMemo(
    () =>
      Object.fromEntries(
        [...Object.keys(state), 'bootstrapState', 'cloudSync', 'holdingsSyncConflict'].map(
          (field) => [
            `set${field[0].toUpperCase()}${field.slice(1)}`,
            (value) => {
              const apply = () =>
                setState((prev) => ({
                  ...prev,
                  [field]: typeof value === 'function' ? value(prev[field]) : value,
                }))
              // Test-only scheduling seam: preserve the real projection update, but
              // let the owner publish its failure before the legacy UI commits it.
              if (field === 'analysisHistoryStatus' && observation?.projectionGate) {
                const next = typeof value === 'function' ? value({ status: 'loading' }) : value
                if (next?.status === 'error') {
                  observation.heldProjections += 1
                  observation.projectionGate.promise.then(apply)
                  return
                }
              }
              apply()
            },
          ]
        )
      ),
    []
  )
  const activePortfolioIdRef = useRef('me')
  const viewModeRef = useRef('portfolio')
  const portfoliosRef = useRef([])
  const portfolioSetterRef = useRef({})
  const bootRuntimeRef = useRef(null)
  const cloudSyncStateRef = useRef({ enabled: false, syncedAt: 0 })
  const cloudSaveTimersRef = useRef({})
  const ui = useMemo(
    () => ({
      restoreTabForPortfolio: boundary.noop,
      resetTransientUiState: boundary.noop,
      setReviewingEvent: boundary.noop,
      setReviewForm: boundary.noop,
    }),
    []
  )
  const runtime = useMemo(
    () => ({ flashSaved: boundary.noop, requestAppConfirmation: boundary.noop }),
    []
  )
  const core = useAppRuntimeCoreLifecycle({
    state: { ...state, tab },
    setters,
    ui,
    runtime,
    refs: {
      activePortfolioIdRef,
      viewModeRef,
      portfoliosRef,
      portfolioSetterRef,
      bootRuntimeRef,
      cloudSyncStateRef,
      cloudSaveTimersRef,
    },
    helpers,
  })
  useLayoutEffect(() => {
    if (!observation) return
    const reading = core.portfolioReadings.fields.analysisHistory
    observation.commits.push({
      requestId: reading?.latestAttempt.requestId,
      reason: reading?.latestAttempt.reason,
      attempt: reading?.latestAttempt.status,
      ui: state.analysisHistoryStatus.status,
    })
  })
  return { ...core, state, rawSetters: setters, activePortfolioIdRef }
}

describe('R2 natural bootstrap/switch/persistence paths', () => {
  let dom
  let helpers
  let storage
  beforeEach(() => {
    dom = new JSDOM('', { url: 'https://portfolio.test/' })
    storage = dom.window.localStorage
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('crypto', webcrypto)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, options) => {
        const action = options?.body ? JSON.parse(options.body).action : ''
        if (action === 'load-holdings') return response({ holdings: [], version: 'v1' })
        if (action === 'load-events') return response({ events: [] })
        if (String(url).includes('action=history')) return response({ history: [] })
        if (String(url).includes('research')) return response({ reports: [] })
        return response({ brain: null, ok: true, version: 'v2' })
      })
    )
    for (const pid of ['me', 'b', 'c'])
      for (const field of PORTFOLIO_STORAGE_FIELDS)
        storage.setItem(`pf-${pid}-${field.suffix}`, JSON.stringify(field.emptyFallback()))
    storage.setItem(
      'pf-me-holdings-v2',
      JSON.stringify([{ code: '2330', name: '台積電', qty: 1, cost: 100, price: 150 }])
    )
    helpers = {
      ...APP_RUNTIME_CORE_LIFECYCLE_HELPERS,
      migrateLegacyPortfolioStorageIfNeeded: async () => {},
      seedDemoinsiderIfNeeded: async () => {},
      applyTradeBackfillPatchesIfNeeded: async () => 0,
      ensurePortfolioRegistry: async () => ({
        portfolios: [
          { id: 'me', name: '我' },
          { id: 'b', name: 'B' },
          { id: 'c', name: 'C' },
        ],
        activePortfolioId: 'me',
        viewMode: 'portfolio',
      }),
    }
  })
  afterEach(() => {
    __resetPortfolioRealtimeSyncForTests()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    dom.window.close()
  })

  it('StrictMode cancelled bootstrap cannot supersede the surviving local read', async () => {
    const firstMigration = deferred()
    let migrationCalls = 0
    const realMigration = helpers.migrateLegacyPortfolioStorageIfNeeded
    helpers.migrateLegacyPortfolioStorageIfNeeded = () => {
      migrationCalls += 1
      return migrationCalls === 1 ? firstMigration.promise : realMigration()
    }
    const { result } = renderHook(() => useHarness(helpers), {
      wrapper: ({ children }) => <StrictMode>{children}</StrictMode>,
    })
    await waitFor(() => expect(result.current.state.ready).toBe(true))
    const request = result.current.readingsOwner.getPortfolio('me').fields.holdings.requestId
    await act(async () => firstMigration.resolve(await realMigration()))
    expect(result.current.state.ready).toBe(true)
    expect(result.current.readingsOwner.getPortfolio('me').fields.holdings.requestId).toBe(request)
    act(() => {
      result.current.rawSetters.setHoldings((rows) => rows.map((row) => ({ ...row, price: 777 })))
      result.current.fieldSetters.setHoldings((rows) => [...rows, { code: 'new-edit', qty: 1 }])
      result.current.fieldSetters.setTradeLog([{ code: 'new-edit', qty: 1 }])
    })
    const committed = result.current.readingsOwner.getPortfolio('me')
    expect(committed.revision).toBe(2)
    expect(committed.fields.holdings.selected.value[0].price).toBe(777)
    expect(committed.fields.holdings.selected.value.map((row) => row.code)).toEqual([
      '2330',
      'new-edit',
    ])
    expect(committed.fields.tradeLog.selected.value).toEqual([{ code: 'new-edit', qty: 1 }])
  })

  it('bootstrap uses typed data once, normal values match the legacy loader, and overview decodes encrypted notes', async () => {
    await writeEncryptedPortfolioField({
      storage,
      plainKey: 'pf-b-notes-v1',
      userIdentity: 'b',
      value: { customNotes: '真正備註' },
    })
    storage.removeItem('pf-b-notes-v1')
    const baseline = await loadPortfolioSnapshot('me')
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.ready).toBe(true))
    await waitFor(() =>
      expect(
        result.current.portfolioReadings.byPortfolio.b?.fields.portfolioNotes?.selected?.value
          .customNotes
      ).toBe('真正備註')
    )
    expect(result.current.state.holdings).toEqual(baseline.holdings)
    expect(result.current.portfolioReadings.fields.holdings.selected.portfolioId).toBe('me')
    expect(result.current.portfolioReadings.effectiveHoldings.map((h) => h.code)).toEqual(['2330'])
    expect(result.current.portfolioReadings.priceEvidence).toBeNull()
    expect(result.current.portfolioReadings.priceRead).toBeNull()
  })
  it('HTTP failure retains local selected and never becomes confirmed-empty; successful empty has a cloud source', async () => {
    fetch.mockImplementation(async (url, options) => {
      const action = options?.body ? JSON.parse(options.body).action : ''
      if (action === 'load-holdings') return response({ holdings: [], version: 'v1' })
      if (String(url).includes('action=history')) return response({ history: [] }, false, 503)
      if (String(url).includes('research')) return response({ reports: [] })
      return response({ events: [], brain: null })
    })
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() =>
      expect(result.current.portfolioReadings.fields.analysisHistory?.latestAttempt.status).toBe(
        'failed'
      )
    )
    expect(result.current.portfolioReadings.fields.analysisHistory.selected.source).toBe(
      'plaintext'
    )
    await waitFor(() =>
      expect(result.current.portfolioReadings.fields.researchHistory?.latestAttempt.source).toBe(
        'cloud'
      )
    )
    expect(result.current.portfolioReadings.fields.researchHistory.selected.value).toEqual([])
    expect(result.current.state.analysisHistoryStatus.status).toBe('error')
  })
  it('late cloud holdings do not overwrite a live edit or its storage', async () => {
    const cloud = deferred()
    const fallback = fetch.getMockImplementation()
    fetch.mockImplementation((url, options) =>
      options?.body && JSON.parse(options.body).action === 'load-holdings'
        ? cloud.promise
        : fallback(url, options)
    )
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.ready).toBe(true))
    await waitFor(() =>
      expect(result.current.portfolioReadings.fields.holdings.latestAttempt.reason).toBe(
        'bootstrap-cloud'
      )
    )
    act(() =>
      result.current.fieldSetters.setHoldings((rows) => rows.map((h) => ({ ...h, qty: 9 })))
    )
    await act(async () =>
      cloud.resolve(response({ holdings: [{ code: 'old', qty: 1 }], version: 'v9' }))
    )
    expect(result.current.state.holdings[0].qty).toBe(9)
    expect(result.current.portfolioReadings.effectiveHoldings[0].qty).toBe(9)
    expect(JSON.parse(storage.getItem('pf-me-holdings-v2'))[0].qty).toBe(9)
    expect(result.current.portfolioReadings.byPortfolio.me.revision).toBe(1)
  })
  it('switch and fast queued pid changes leave only the current pid in active readings', async () => {
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.ready).toBe(true))
    await act(async () => {
      await result.current.switchPortfolio('b')
    })
    expect(result.current.portfolioReadings.activePortfolioId).toBe('b')
    expect(result.current.state.holdings).toEqual([])
    act(() => {
      result.current.switchPortfolio('me')
      result.current.switchPortfolio('c')
    })
    await waitFor(() => expect(result.current.activePortfolioId).toBe('c'))
    expect(result.current.portfolioReadings.activePortfolioId).toBe('c')
    expect(result.current.portfolioReadings.fields.holdings.selected.portfolioId).toBe('c')
  })
  it('failed local projection is not written back: a second mount still sees the failure', async () => {
    storage.setItem('pf-me-log-v2', '{')
    storage.removeItem('pf-me-news-events-v1')
    fetch.mockResolvedValue(response({}, false, 503))
    const first = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(first.result.current.state.ready).toBe(true))
    await waitFor(() => expect(first.result.current.state.cloudSync).toBe(true))
    expect(storage.getItem('pf-me-log-v2')).toBe('{')
    expect(storage.getItem('pf-me-news-events-v1')).toBeNull()
    first.unmount()
    const second = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(second.result.current.state.ready).toBe(true))
    expect(second.result.current.portfolioReadings.fields.tradeLog.selected).toBeUndefined()
    expect(second.result.current.portfolioReadings.fields.tradeLog.latestAttempt.status).toBe(
      'failed'
    )
  })
  it('TTL refresh accepts confirmed empty and rejects an older response after an edit', async () => {
    const { result, rerender } = renderHook(({ tab }) => useHarness(helpers, tab), {
      initialProps: { tab: 'holdings' },
    })
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    const delayed = deferred()
    const original = fetch.getMockImplementation()
    fetch.mockImplementation((url, options) =>
      String(url).includes('action=history') ? delayed.promise : original(url, options)
    )
    storage.setItem('pf-analysis-cloud-sync-at', '1')
    rerender({ tab: 'daily' })
    await waitFor(() =>
      expect(result.current.portfolioReadings.fields.analysisHistory.latestAttempt.reason).toBe(
        'ttl-history'
      )
    )
    act(() => result.current.fieldSetters.setTradeLog([{ code: '2330', qty: 1 }]))
    await act(async () => delayed.resolve(response({ history: [{ id: 'late' }] })))
    expect(result.current.state.analysisHistory).toEqual([])
    expect(result.current.portfolioReadings.fields.analysisHistory.latestAttempt.errorCode).toBe(
      'superseded-by-edit'
    )
    expect(result.current.state.analysisHistoryStatus.status).toBe('error')
    storage.setItem('pf-analysis-cloud-sync-at', String(Date.now()))
    act(() => result.current.fieldSetters.setAnalysisHistory([{ id: 'explicit-edit' }]))
    expect(result.current.state.analysisHistoryStatus.status).toBe('success')
    storage.setItem('pf-research-cloud-sync-at', '1')
    rerender({ tab: 'research' })
    await waitFor(() =>
      expect(result.current.portfolioReadings.fields.researchHistory.latestAttempt.reason).toBe(
        'ttl-research'
      )
    )
    await waitFor(() =>
      expect(result.current.portfolioReadings.fields.researchHistory.latestAttempt.status).toBe(
        'confirmed'
      )
    )
    expect(result.current.portfolioReadings.fields.researchHistory.selected).toMatchObject({
      source: 'cloud',
      value: [],
    })
  })
  it.each(['natural', 'held projection'])(
    'storage realtime uses the typed read outcome; corrupt event cannot wash into success (%s)',
    async (schedule) => {
      const observation = {
        commits: [],
        heldProjections: 0,
        projectionGate: schedule === 'held projection' ? deferred() : null,
      }
      const { result } = renderHook(() => useHarness(helpers, 'holdings', observation))
      try {
        await waitFor(() => {
          expect(result.current.state.cloudSync).toBe(true)
          expect(result.current.state.analysisHistoryStatus.status).toBe('success')
        })
        const priorRequest = result.current.portfolioReadings.fields.analysisHistory.requestId
        storage.setItem('pf-me-analysis-history-v1', '{')
        act(() =>
          window.dispatchEvent(
            new StorageEvent('storage', { key: 'pf-me-analysis-history-v1', newValue: '{' })
          )
        )
        await waitFor(() => {
          const reading = result.current.portfolioReadings.fields.analysisHistory
          expect(reading.latestAttempt.reason).toBe('realtime-storage')
          expect(reading.latestAttempt.status).toBe('failed')
          expect(reading.requestId).not.toBe(priorRequest)
        })
        if (observation.projectionGate) {
          expect(observation.heldProjections).toBeGreaterThan(0)
          expect(result.current.state.analysisHistoryStatus.status).toBe('loading')
        }

        // Start the assertion while a delayed projection is still held. The
        // independent controller releases it; owner failure alone is not UI error.
        const errorProjection = waitFor(() => {
          const commit = observation.commits.at(-1)
          expect(commit.reason, 'corrupt realtime reason').toBe('realtime-storage')
          expect(commit.attempt, 'corrupt typed outcome').toBe('failed')
          expect(commit.ui, 'corrupt realtime UI projection').toBe('error')
        })
        errorProjection.catch(() => {})
        await act(async () => observation.projectionGate?.resolve())
        await errorProjection

        const requestId = result.current.portfolioReadings.fields.analysisHistory.requestId
        const start = observation.commits.findIndex(
          (commit) => commit.requestId === requestId && commit.ui === 'loading'
        )
        expect(start, 'corrupt attempt must commit UI loading').toBeGreaterThanOrEqual(0)
        const corruptCommits = observation.commits.slice(start)
        expect(corruptCommits.length, 'corrupt committed trace must be nonempty').toBeGreaterThan(0)
        expect(corruptCommits.every((commit) => commit.requestId === requestId)).toBe(true)
        expect(
          corruptCommits.map((commit) => commit.ui),
          'corrupt must never commit success'
        ).not.toContain('success')
        expect(corruptCommits.map((commit) => commit.attempt)).not.toContain('confirmed')
        expect(corruptCommits.at(-1)).toMatchObject({ attempt: 'failed', ui: 'error' })
        expect(storage.getItem('pf-me-analysis-history-v1')).toBe('{')

        storage.setItem('pf-me-analysis-history-v1', '[]')
        act(() =>
          window.dispatchEvent(
            new StorageEvent('storage', { key: 'pf-me-analysis-history-v1', newValue: '[]' })
          )
        )
        await waitFor(() => {
          const reading = result.current.portfolioReadings.fields.analysisHistory
          expect(reading.requestId).not.toBe(requestId)
          expect(reading.latestAttempt.reason).toBe('realtime-storage')
          expect(reading.latestAttempt.status).toBe('confirmed')
          expect(result.current.state.analysisHistoryStatus.status, 'repaired realtime UI').toBe(
            'success'
          )
        })
        expect(
          result.current.portfolioReadings.fields.analysisHistory.selected,
          'repaired selected value'
        ).toMatchObject({ source: 'plaintext', value: [] })
      } finally {
        await act(async () => observation.projectionGate?.resolve())
      }
    }
  )
  it('legacy success and fallback state cannot feed confirmation or automatic persistence', async () => {
    storage.removeItem('pf-me-holdings-v2')
    fetch.mockResolvedValue(response({}, false, 503))
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.ready).toBe(true))
    act(() => {
      result.current.rawSetters.setHoldings([])
      result.current.rawSetters.setAnalysisHistoryStatus({ status: 'success', message: '' })
    })
    expect(result.current.portfolioReadings.fields.holdings.selected).toBeUndefined()
    expect(result.current.portfolioReadings.effectiveHoldings).toEqual([])
    expect(storage.getItem('pf-me-holdings-v2')).toBeNull()
  })
  it('late notes encryption cannot overwrite a newer explicit edit', async () => {
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.ready).toBe(true))
    // Let the initial plaintext migrations finish before controlling encryption.
    await waitFor(() => expect(storage.getItem('pf-me-notes-v1')).toBeNull())
    const barrier = deferred()
    const encrypt = webcrypto.subtle.encrypt.bind(webcrypto.subtle)
    let calls = 0
    const spy = vi.spyOn(webcrypto.subtle, 'encrypt').mockImplementation(async (...args) => {
      const encrypted = await encrypt(...args)
      calls += 1
      if (calls === 1) await barrier.promise
      return encrypted
    })
    await act(async () => result.current.fieldSetters.setPortfolioNotes({ customNotes: 'old' }))
    await waitFor(() => expect(spy).toHaveBeenCalled())
    await act(async () => result.current.fieldSetters.setPortfolioNotes({ customNotes: 'new' }))
    await waitFor(async () =>
      expect(
        (await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })).value
          ?.customNotes
      ).toBe('new')
    )
    await act(async () => barrier.resolve())
    const stored = await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
    expect(stored.value.customNotes).toBe('new')
    expect(result.current.portfolioReadings.fields.portfolioNotes.selected.value.customNotes).toBe(
      'new'
    )
  })

  it('legacy active header never values a holding at a price that no quote backs', async () => {
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.ready).toBe(true))
    act(() =>
      result.current.rawSetters.setHoldings((rows) => rows.map((row) => ({ ...row, price: 777 })))
    )
    expect(result.current.portfolioSummaries.find((p) => p.id === 'me')).toMatchObject({
      totalValue: null,
      missingPriceCount: 1,
    })
    expect(result.current.portfolioReadings.fields.holdings.selected.value[0].price).toBe(150)
    expect(result.current.portfolioReadings.priceEvidence).toBeNull()
    expect(result.current.readingsOwner.getPortfolio('me').revision).toBe(0)
  })

  it('management overview uses the selected per-pid authority even when plaintext is stale', async () => {
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.ready).toBe(true))
    await act(async () => {
      const token = result.current.readingsOwner.begin('b', ['holdings'])
      result.current.readingsOwner.acceptEvent(token, 'holdings', [{ code: 'cloud-only', qty: 4 }])
    })
    expect(JSON.parse(storage.getItem('pf-b-holdings-v2'))).toEqual([])
    expect(result.current.portfolioSummaries.find((p) => p.id === 'b').holdingCount).toBe(1)
    expect(result.current.portfolioSummaries.find((p) => p.id === 'b').missingPriceCount).toBe(1)
  })

  it('background realtime updates non-active pid without laundering failed reads into empty', async () => {
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.ready).toBe(true))
    storage.setItem(
      'pf-b-holdings-v2',
      JSON.stringify([{ code: 'missing-price', qty: 4, cost: 0 }])
    )
    act(() =>
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'pf-b-holdings-v2',
          newValue: storage.getItem('pf-b-holdings-v2'),
        })
      )
    )
    await waitFor(() =>
      expect(result.current.portfolioReadings.byPortfolio.b.effectiveHoldings[0]?.code).toBe(
        'missing-price'
      )
    )
    expect(result.current.activePortfolioId).toBe('me')
    expect(result.current.state.holdings[0].code).toBe('2330')
    expect(result.current.portfolioSummaries.find((p) => p.id === 'b').missingPriceCount).toBe(1)
  })
})
