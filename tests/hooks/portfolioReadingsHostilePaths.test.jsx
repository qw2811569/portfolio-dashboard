// Regression witnesses adopted from Claude review of R2 tree 112ebb36.
// H7 guards the authorized failed-only seed carrier through reload and explicit edit.
import { act, renderHook, waitFor } from '@testing-library/react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { readFieldOutcome } from '../../src/lib/portfolioReadings.js'
import { JSDOM } from 'jsdom'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PORTFOLIO_STORAGE_FIELDS } from '../../src/constants.js'
import { APP_RUNTIME_CORE_LIFECYCLE_HELPERS } from '../../src/hooks/useAppRuntimeHelperCatalog.js'
import { useAppRuntimeCoreLifecycle } from '../../src/hooks/useAppRuntimeCoreLifecycle.js'
import {
  createPortfolioReadingsOwner,
  PORTFOLIO_READING_FIELDS,
} from '../../src/hooks/usePortfolioReadingsRuntime.js'
import {
  encryptLocalStorageValue,
  readEncryptedPortfolioField,
  getEncryptedPortfolioFieldKey,
  writeEncryptedPortfolioField,
} from '../../src/lib/localStorageCrypto.js'
import {
  canonicalizeEncryptedPortfolioStorage,
  collectPortfolioBackupStorage,
} from '../../src/lib/portfolioUtils.js'
import * as localCrypto from '../../src/lib/localStorageCrypto.js'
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
  const promise = new Promise((a) => {
    resolve = a
  })
  return { promise, resolve }
}
const response = (data, ok = true, status = 200) => ({ ok, status, json: async () => data })
const confirmed = (pid, field) => ({
  portfolioId: pid,
  field,
  status: 'confirmed',
  value: field === 'portfolioNotes' ? {} : [],
  source: 'plaintext',
  authority: 'unknown',
  freshness: 'unknown',
  cohort: 'unknown',
  attempts: [],
  errorCode: null,
})

function useHarness(helpers, tab = 'holdings', afterLoad = null) {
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
            (value) =>
              setState((prev) => ({
                ...prev,
                [field]: typeof value === 'function' ? value(prev[field]) : value,
              })),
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
  // Test-only boundary: commit a foreign write after hydration, before passive persistence.
  useLayoutEffect(() => {
    if (state.ready) afterLoad?.(core, state)
  }, [state.ready, afterLoad, core])
  return { ...core, state, rawSetters: setters, activePortfolioIdRef }
}

describe('Claude R2 hostile witnesses (owner primitive)', () => {
  it('H1 a single-field begin during a six-field read must not void the read or strand other fields', async () => {
    const gate = deferred()
    const owner = createPortfolioReadingsOwner({ readSnapshot: () => gate.promise })
    const loading = owner.load('a', { foreground: true })
    owner.begin('a', ['analysisHistory'], {
      foreground: true,
      activatePortfolio: false,
      reason: 'ttl-history',
    })
    gate.resolve({
      fields: Object.fromEntries(PORTFOLIO_READING_FIELDS.map((f) => [f, confirmed('a', f)])),
    })
    const settled = await loading
    const statuses = Object.fromEntries(
      ['holdings', 'tradeLog', 'newsEvents', 'researchHistory', 'portfolioNotes'].map((f) => [
        f,
        owner.getPortfolio('a').fields[f].latestAttempt.status,
      ])
    )
    expect({ settled: settled !== null, statuses }).toEqual({
      settled: true,
      statuses: {
        holdings: 'confirmed',
        tradeLog: 'confirmed',
        newsEvents: 'confirmed',
        researchHistory: 'confirmed',
        portfolioNotes: 'confirmed',
      },
    })
  })
})

describe('Claude R2 hostile witnesses (natural paths)', () => {
  let dom
  let helpers
  let storage
  let writes
  let onGet
  beforeEach(() => {
    dom = new JSDOM('', { url: 'https://portfolio.test/' })
    const real = dom.window.localStorage
    writes = []
    onGet = null
    storage = {
      getItem: (key) => {
        if (onGet) onGet(key)
        return real.getItem(key)
      },
      setItem: (key, value) => {
        writes.push({ op: 'set', key, value: String(value) })
        real.setItem(key, value)
      },
      removeItem: (key) => {
        writes.push({ op: 'remove', key })
        real.removeItem(key)
      },
      key: (i) => real.key(i),
      clear: () => real.clear(),
      get length() {
        return real.length
      },
      real,
    }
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
        real.setItem(`pf-${pid}-${field.suffix}`, JSON.stringify(field.emptyFallback()))
    real.setItem(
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

  const trackMigrations = (match) => {
    const pending = []
    const migrate = localCrypto.migratePortfolioField
    vi.spyOn(localCrypto, 'migratePortfolioField').mockImplementation((options) => {
      const promise = migrate(options)
      if (match(options.plainKey)) pending.push(promise)
      return promise
    })
    const drain = async () => {
      let seen = 0
      while (seen < pending.length) {
        const batch = pending.slice(seen)
        seen = pending.length
        await act(async () => {
          await Promise.allSettled(batch)
        })
      }
    }
    return { drain, pending }
  }

  it('H2 a live edit during trade backfill must not crash the cloud full sync (snapshot=null)', async () => {
    const backfill = deferred()
    helpers.applyTradeBackfillPatchesIfNeeded = () => backfill.promise
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.ready).toBe(true))
    act(() => {
      result.current.fieldSetters.setTradeLog([{ code: '2330', qty: 1 }])
      result.current.fieldSetters.setNewsEvents([{ id: 'local-news-edit', title: 'local edit' }])
    })
    await act(async () => backfill.resolve(1))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    const crashes = warn.mock.calls
      .filter((call) => String(call[0]).includes('Cloud full sync failed'))
      .map((call) => String(call[1]))
    expect(crashes).toEqual([])
    expect(result.current.state.newsEvents.map((event) => event.id)).toContain('local-news-edit')
  })

  it('H3 a background storage event for the target pid must not silently abandon a switch', async () => {
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.ready).toBe(true))
    await waitFor(() => expect(result.current.portfolioReadings.byPortfolio.b).toBeTruthy())
    let armed = true
    onGet = (key) => {
      if (armed && key === 'pf-b-targets-v1') {
        armed = false
        window.dispatchEvent(new StorageEvent('storage', { key: 'pf-b-holdings-v2' }))
      }
    }
    await act(async () => {
      await result.current.switchPortfolio('b')
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect({
      armedFired: armed === false,
      legacyActive: result.current.activePortfolioId,
      readingsActive: result.current.portfolioReadings.activePortfolioId,
      holdingsCodes: result.current.state.holdings.map((h) => h.code),
    }).toEqual({ armedFired: true, legacyActive: 'b', readingsActive: 'b', holdingsCodes: [] })
  })

  it('H3b a foreground storage event during the bootstrap read must not leave the app never-ready', async () => {
    let armed = true
    onGet = (key) => {
      if (armed && key === 'pf-me-targets-v1') {
        armed = false
        window.dispatchEvent(new StorageEvent('storage', { key: 'pf-me-holdings-v2' }))
      }
    }
    const { result } = renderHook(() => useHarness(helpers))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1500))
    })
    expect({ armedFired: armed === false, ready: result.current.state.ready }).toEqual({
      armedFired: true,
      ready: true,
    })
  })

  it('H3c after an abandoned switch, the same switch request is a no-op', async () => {
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.ready).toBe(true))
    await waitFor(() => expect(result.current.portfolioReadings.byPortfolio.b).toBeTruthy())
    let armed = true
    onGet = (key) => {
      if (armed && key === 'pf-b-targets-v1') {
        armed = false
        window.dispatchEvent(new StorageEvent('storage', { key: 'pf-b-holdings-v2' }))
      }
    }
    await act(async () => {
      await result.current.switchPortfolio('b')
    })
    await act(async () => {
      await result.current.switchPortfolio('b')
      await new Promise((r) => setTimeout(r, 50))
    })
    expect({
      legacyActive: result.current.activePortfolioId,
      storedActive: storage.real.getItem('pf-active-portfolio-v1'),
    }).toMatchObject({ legacyActive: 'b' })
  })

  it('H4 a foreign-tab notes write must not be echoed back as a fresh ciphertext (two-tab loop)', async () => {
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    const encryptedKey = getEncryptedPortfolioFieldKey('pf-me-notes-v1')
    await writeEncryptedPortfolioField({
      storage: storage.real,
      plainKey: 'pf-me-notes-v1',
      userIdentity: 'me',
      value: { customNotes: '另一個分頁寫的' },
      removePlaintext: true,
    })
    const foreignCipher = storage.real.getItem(encryptedKey)
    writes.length = 0
    act(() =>
      window.dispatchEvent(
        new StorageEvent('storage', { key: encryptedKey, newValue: foreignCipher })
      )
    )
    await act(async () => {
      await new Promise((r) => setTimeout(r, 150))
    })
    const echoed = writes.filter((w) => w.key === encryptedKey || w.key === 'pf-me-notes-v1')
    console.log('H4 appliedToLegacy', result.current.state.portfolioNotes?.customNotes)
    expect({
      echoedWrites: echoed.map((w) => `${w.op}:${w.key}`),
      cipherChanged: storage.real.getItem(encryptedKey) !== foreignCipher,
    }).toEqual({ echoedWrites: [], cipherChanged: false })
  })

  it('H4b feeding each echo back (same code in the other tab) keeps producing writes: unbounded two-tab loop', async () => {
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    const encryptedKey = getEncryptedPortfolioFieldKey('pf-me-notes-v1')
    await writeEncryptedPortfolioField({
      storage: storage.real,
      plainKey: 'pf-me-notes-v1',
      userIdentity: 'me',
      value: { customNotes: '另一個分頁寫的' },
      removePlaintext: true,
    })
    let nextKey = encryptedKey
    const rounds = []
    for (let round = 0; round < 5; round += 1) {
      writes.length = 0
      act(() => window.dispatchEvent(new StorageEvent('storage', { key: nextKey })))
      await act(async () => {
        await new Promise((r) => setTimeout(r, 300))
      })
      const notesWrites = writes.filter((w) => w.key === encryptedKey || w.key === 'pf-me-notes-v1')
      rounds.push(
        notesWrites
          .map((w) => `${w.op}:${w.key.endsWith('.encrypted') ? 'enc' : 'plain'}`)
          .join(',')
      )
      if (notesWrites.length === 0) break
      nextKey = notesWrites[notesWrites.length - 1].key
    }
    console.log('H4b rounds', JSON.stringify(rounds))
    expect(rounds.filter(Boolean).length).toBe(0)
  })

  it('H4c a foreign-tab write that lands while the boot migration is encrypting must survive it', async () => {
    // H4 only reaches this window on a slow machine; hold the boot migration's encrypt instead.
    const plainKey = 'pf-me-notes-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
    const gate = deferred()
    const encrypted = deferred()
    let gated = false
    const subtle = new Proxy(webcrypto.subtle, {
      get: (target, prop) => {
        if (prop !== 'encrypt') {
          const value = target[prop]
          return typeof value === 'function' ? value.bind(target) : value
        }
        return async (algorithm, key, data) => {
          const aad = algorithm.additionalData && new TextDecoder().decode(algorithm.additionalData)
          if (gated || aad !== plainKey) return target.encrypt(algorithm, key, data)
          gated = true
          await gate.promise
          const out = await target.encrypt(algorithm, key, data)
          encrypted.resolve()
          return out
        }
      },
    })
    vi.stubGlobal('crypto', {
      subtle,
      getRandomValues: (bytes) => webcrypto.getRandomValues(bytes),
    })
    // Await the real migration promise, not encrypt + a tick: a delayed commit must be observed.
    const originalMigrate = localCrypto.migratePortfolioField
    let notesMigration
    vi.spyOn(localCrypto, 'migratePortfolioField').mockImplementation((options) => {
      const pending = originalMigrate(options)
      if (options.plainKey === plainKey && !notesMigration) notesMigration = pending
      return pending
    })
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(gated).toBe(true), { timeout: 5000 })
    expect(notesMigration).toBeInstanceOf(Promise)
    await writeEncryptedPortfolioField({
      storage: storage.real,
      plainKey,
      userIdentity: 'me',
      value: { customNotes: '另一個分頁寫的' },
      removePlaintext: true,
    })
    const foreignCipher = storage.real.getItem(encryptedKey)
    writes.length = 0
    const notesWrites = () =>
      writes
        .filter((w) => w.key === encryptedKey || w.key === plainKey)
        .map((w) => `${w.op}:${w.key}`)
    await act(async () => {
      gate.resolve()
      await encrypted.promise
      await notesMigration
    })
    expect({
      migrationWrites: notesWrites(),
      cipherChanged: storage.real.getItem(encryptedKey) !== foreignCipher,
    }).toEqual({ migrationWrites: [], cipherChanged: false })
    act(() =>
      window.dispatchEvent(
        new StorageEvent('storage', { key: encryptedKey, newValue: foreignCipher })
      )
    )
    await waitFor(() =>
      expect(result.current.state.portfolioNotes?.customNotes).toBe('另一個分頁寫的')
    )
    expect(notesWrites()).toEqual([])
  })

  it('H4d preserves foreign ciphertext between boot load and notes effect commit', async () => {
    const plainKey = 'pf-me-notes-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
    const older = { customNotes: 'boot snapshot older' }
    const newer = { customNotes: 'foreign ciphertext newer' }
    storage.real.setItem(plainKey, JSON.stringify(older))
    const foreignCipher = JSON.stringify(
      await encryptLocalStorageValue(newer, { userIdentity: 'me', aad: plainKey })
    )
    const pending = []
    const migrate = localCrypto.migratePortfolioField
    vi.spyOn(localCrypto, 'migratePortfolioField').mockImplementation((options) => {
      const promise = migrate(options)
      if (options.plainKey === plainKey) pending.push(promise)
      return promise
    })
    let injected = false
    const afterLoad = (core) => {
      if (injected) return
      expect(core.readingsOwner.getPortfolio('me').legacy.portfolioNotes).toMatchObject(older)
      injected = true
      // Foreign tab uses its own Storage object; its storage event can arrive later.
      storage.real.setItem(encryptedKey, foreignCipher)
      storage.real.removeItem(plainKey)
      writes.length = 0
    }
    const { result } = renderHook(() => useHarness(helpers, 'holdings', afterLoad))
    await waitFor(() => expect(injected).toBe(true))
    await act(async () => {
      await Promise.all(pending)
    })
    const stored = await readEncryptedPortfolioField({ plainKey, userIdentity: 'me' })
    expect({
      plaintext: storage.real.getItem(plainKey),
      cipherUnchanged: storage.real.getItem(encryptedKey) === foreignCipher,
      decrypted: stored.value,
      notesWrites: writes.filter((w) => [plainKey, encryptedKey].includes(w.key)),
    }).toEqual({ plaintext: null, cipherUnchanged: true, decrypted: newer, notesWrites: [] })
    expect(result.current.state.portfolioNotes).toMatchObject(older)
  })

  it.each(['me', 'b'])(
    '#1463 preserves foreign history ciphertext between %s hydration and persistence',
    async (pid) => {
      // Isolate hydration from the separate, explicit cloud-merge writer.
      storage.real.setItem('pf-cloud-sync-at', String(Date.now()))
      const plainKey = `pf-${pid}-analysis-history-v1`
      const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
      const older = [{ id: 'older-history', date: '2026-10-08', aiInsight: 'older' }]
      const newer = [{ id: 'foreign-history', date: '2026-10-09', aiInsight: 'newer' }]
      storage.real.setItem(plainKey, JSON.stringify(older))
      const foreignCipher = JSON.stringify(
        await encryptLocalStorageValue(newer, { userIdentity: pid, aad: plainKey })
      )
      let injected = false
      const afterLoad = (core, state) => {
        if (
          injected ||
          core.activePortfolioId !== pid ||
          state.analysisHistory?.[0]?.id !== older[0].id
        )
          return
        expect(core.readingsOwner.getPortfolio(pid).fields.analysisHistory.selected.value).toEqual(
          older
        )
        injected = true
        // Another tab writes through its own Storage; delivery of its event is delayed.
        storage.real.setItem(encryptedKey, foreignCipher)
        storage.real.removeItem(plainKey)
        writes.length = 0
      }
      const { result } = renderHook(() => useHarness(helpers, 'holdings', afterLoad))
      await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
      if (pid === 'b') {
        act(() => result.current.fieldSetters.setAnalysisHistory([{ id: 'edit-in-me' }]))
        await act(async () => {
          await result.current.switchPortfolio(pid)
        })
      }
      await waitFor(() => expect(injected).toBe(true))
      const stored = await readEncryptedPortfolioField({ plainKey, userIdentity: pid })
      expect({
        plaintext: storage.real.getItem(plainKey),
        cipherUnchanged: storage.real.getItem(encryptedKey) === foreignCipher,
        decrypted: stored.value,
        historyWrites: writes.filter((w) => [plainKey, encryptedKey].includes(w.key)),
      }).toEqual({ plaintext: null, cipherUnchanged: true, decrypted: newer, historyWrites: [] })
      expect(result.current.state.analysisHistory).toMatchObject(older)
      expect(result.current.state.analysisHistory[0]).toMatchObject({
        analysisStage: 'legacy',
        analysisVersion: 1,
      })
    }
  )

  it('#1463 saves history edits after boot, switch and external projection without echoing storage', async () => {
    storage.real.setItem('pf-cloud-sync-at', String(Date.now()))
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    const edit = [{ id: 'local-after-boot' }]
    act(() => result.current.fieldSetters.setAnalysisHistory(edit))
    expect(JSON.parse(storage.real.getItem('pf-me-analysis-history-v1'))).toEqual(edit)
    await act(async () => {
      await result.current.switchPortfolio('b')
    })
    const bEdit = [{ id: 'local-in-b' }]
    act(() => result.current.fieldSetters.setAnalysisHistory(() => bEdit))
    expect(JSON.parse(storage.real.getItem('pf-b-analysis-history-v1'))).toEqual(bEdit)
    await act(async () => {
      await result.current.switchPortfolio('me')
    })
    expect(result.current.state.analysisHistory).toMatchObject(edit)
    const foreign = [{ id: 'foreign-before-edit' }]
    const plainKey = 'pf-me-analysis-history-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
    await writeEncryptedPortfolioField({
      storage: storage.real,
      plainKey,
      userIdentity: 'me',
      value: foreign,
      removePlaintext: true,
    })
    const cipher = storage.real.getItem(encryptedKey)
    writes.length = 0
    act(() =>
      window.dispatchEvent(new StorageEvent('storage', { key: encryptedKey, newValue: cipher }))
    )
    await waitFor(() => expect(result.current.state.analysisHistory).toMatchObject(foreign))
    expect(storage.real.getItem(encryptedKey)).toBe(cipher)
    expect(writes.filter((w) => [plainKey, encryptedKey].includes(w.key))).toEqual([])
    const laterEdit = [{ id: 'local-after-foreign' }]
    act(() => result.current.fieldSetters.setAnalysisHistory((prev) => [...prev, ...laterEdit]))
    expect(JSON.parse(storage.real.getItem(plainKey))).toMatchObject([...foreign, ...laterEdit])
    expect(storage.real.getItem(encryptedKey)).toBeNull()
    expect(JSON.parse(storage.real.getItem('pf-b-analysis-history-v1'))).toEqual(bEdit)
  })

  it('H4e saves real notes edits after boot, portfolio switch, and a foreign-tab write', async () => {
    const pending = []
    const migrate = localCrypto.migratePortfolioField
    vi.spyOn(localCrypto, 'migratePortfolioField').mockImplementation((options) => {
      const promise = migrate(options)
      if (options.plainKey.endsWith('-notes-v1')) pending.push(promise)
      return promise
    })
    const drain = async () => {
      // Await every real migration; a rerender may enqueue one while the previous settles.
      let seen = 0
      while (seen < pending.length) {
        const batch = pending.slice(seen)
        seen = pending.length
        await act(async () => {
          await Promise.all(batch)
        })
      }
    }
    const assertSaved = async (pid, expected) => {
      await drain()
      const plainKey = `pf-${pid}-notes-v1`
      expect(storage.real.getItem(plainKey)).toBeNull()
      expect(storage.real.getItem(getEncryptedPortfolioFieldKey(plainKey))).toContain('"AES-GCM"')
      expect(await readEncryptedPortfolioField({ plainKey, userIdentity: pid })).toMatchObject({
        status: 'decrypted',
        value: expected,
      })
    }
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    await drain()
    const edit = { customNotes: 'real edit after boot' }
    act(() => result.current.fieldSetters.setPortfolioNotes(edit))
    await assertSaved('me', edit)
    const meCipher = storage.real.getItem('pf-me-notes-v1.encrypted')
    await act(async () => {
      await result.current.switchPortfolio('b')
    })
    await drain()
    expect(result.current.activePortfolioId).toBe('b')
    expect(storage.real.getItem('pf-me-notes-v1.encrypted')).toBe(meCipher)
    const bEdit = { customNotes: 'edit in portfolio b' }
    act(() => result.current.fieldSetters.setPortfolioNotes(bEdit))
    await assertSaved('b', bEdit)
    await act(async () => {
      await result.current.switchPortfolio('me')
    })
    await drain()
    expect(result.current.state.portfolioNotes).toMatchObject(edit)
    const foreign = { customNotes: 'foreign before local edit' }
    await writeEncryptedPortfolioField({
      storage: storage.real,
      plainKey: 'pf-me-notes-v1',
      userIdentity: 'me',
      value: foreign,
      removePlaintext: true,
    })
    const foreignCipher = storage.real.getItem('pf-me-notes-v1.encrypted')
    writes.length = 0
    act(() =>
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'pf-me-notes-v1.encrypted',
          newValue: foreignCipher,
        })
      )
    )
    await waitFor(() => expect(result.current.state.portfolioNotes).toMatchObject(foreign))
    await drain()
    expect(storage.real.getItem('pf-me-notes-v1.encrypted')).toBe(foreignCipher)
    expect(writes.filter((w) => w.key.includes('-notes-v1'))).toEqual([])
    const laterEdit = { customNotes: 'local edit after foreign' }
    act(() => result.current.fieldSetters.setPortfolioNotes(laterEdit))
    await assertSaved('me', laterEdit)
    expect(storage.real.getItem('pf-me-notes-v1.encrypted')).not.toBe(foreignCipher)
    await assertSaved('b', bEdit)
  })

  it('H4g C1 switch-in: foreign ciphertext landing between b snapshot load and b notes effect survives', async () => {
    const plainKey = 'pf-b-notes-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
    const olderB = { customNotes: 'b stored older' }
    const newerB = { customNotes: 'b foreign newer' }
    storage.real.removeItem(plainKey)
    storage.real.setItem(
      encryptedKey,
      JSON.stringify(await encryptLocalStorageValue(olderB, { userIdentity: 'b', aad: plainKey }))
    )
    const foreignCipher = JSON.stringify(
      await encryptLocalStorageValue(newerB, { userIdentity: 'b', aad: plainKey })
    )
    const { drain, pending } = trackMigrations((key) => key === plainKey)
    let injected = false
    const afterLoad = (core, state) => {
      if (injected) return
      if (
        core.activePortfolioId !== 'b' ||
        state.portfolioNotes?.customNotes !== olderB.customNotes
      )
        return
      injected = true
      storage.real.setItem(encryptedKey, foreignCipher)
      writes.length = 0
    }
    const { result } = renderHook(() => useHarness(helpers, 'holdings', afterLoad))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    await drain()
    // Make 'me' an edited projection first, so a carried edited flag would matter.
    act(() => result.current.fieldSetters.setPortfolioNotes({ customNotes: 'me edit' }))
    await drain()
    await act(async () => {
      await result.current.switchPortfolio('b')
    })
    await waitFor(() => expect(injected).toBe(true))
    expect(pending.length).toBeGreaterThan(0)
    await drain()
    const stored = await readEncryptedPortfolioField({ plainKey, userIdentity: 'b' })
    expect({
      plaintext: storage.real.getItem(plainKey),
      cipherUnchanged: storage.real.getItem(encryptedKey) === foreignCipher,
      decrypted: stored.value,
      bWrites: writes.filter((w) => [plainKey, encryptedKey].includes(w.key)),
    }).toEqual({ plaintext: null, cipherUnchanged: true, decrypted: newerB, bWrites: [] })
  })

  it('H4h C2 degraded boot: valid plaintext beside an undecryptable sidecar must stay readable after boot', async () => {
    const plainKey = 'pf-me-notes-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
    const only = { customNotes: 'only readable copy' }
    const plainBytes = JSON.stringify(only, null, 2) + '\n'
    storage.real.setItem(plainKey, plainBytes)
    storage.real.setItem(
      encryptedKey,
      JSON.stringify({
        v: 1,
        alg: 'AES-GCM',
        kdf: 'PBKDF2-SHA256',
        iv: 'AAAAAAAAAAAAAAAA',
        data: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      })
    )
    const before = await readFieldOutcome({
      portfolioId: 'me',
      field: 'portfolioNotes',
      storage: storage.real,
    })
    expect({ status: before.status, degraded: before.degraded, value: before.value }).toEqual({
      status: 'confirmed',
      degraded: true,
      value: only,
    })
    const { drain, pending } = trackMigrations((key) => key === plainKey)
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    expect(pending.length).toBeGreaterThan(0)
    await drain()
    const nextBoot = await readFieldOutcome({
      portfolioId: 'me',
      field: 'portfolioNotes',
      storage: storage.real,
    })
    expect({
      ui: result.current.state.portfolioNotes?.customNotes,
      nextBootStatus: nextBoot.status,
      nextBootValue: nextBoot.value,
      plaintext: storage.real.getItem(plainKey),
    }).toMatchObject({
      ui: 'only readable copy',
      nextBootStatus: 'confirmed',
      nextBootValue: only,
      plaintext: null,
    })
    expect(nextBoot.source).toBe('encrypted')
    expect(nextBoot.degraded).toBe(false)
    expect(writes.filter((w) => w.key === plainKey && w.op === 'set')).toEqual([])
    expect(writes.some((w) => w.key === encryptedKey && w.op === 'set')).toBe(true)
    const edit = { customNotes: 'real edit repairs degraded storage' }
    act(() => result.current.fieldSetters.setPortfolioNotes(edit))
    await drain()
    expect(storage.real.getItem(plainKey)).toBeNull()
    expect(
      await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage: storage.real })
    ).toMatchObject({ status: 'confirmed', source: 'encrypted', degraded: false, value: edit })
  })

  it('H4f an edit at the first ready commit is saved, not swallowed as a boot baseline', async () => {
    const pending = []
    const migrate = localCrypto.migratePortfolioField
    vi.spyOn(localCrypto, 'migratePortfolioField').mockImplementation((options) => {
      const promise = migrate(options)
      if (options.plainKey === 'pf-me-notes-v1') pending.push(promise)
      return promise
    })
    const edit = { customNotes: 'first ready edit' }
    let edited = false
    const { result } = renderHook(() =>
      useHarness(helpers, 'holdings', (core) => {
        if (edited) return
        edited = true
        core.fieldSetters.setPortfolioNotes(edit)
      })
    )
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    await act(async () => {
      await Promise.all(pending)
    })
    expect(storage.real.getItem('pf-me-notes-v1')).toBeNull()
    expect(
      await readEncryptedPortfolioField({ plainKey: 'pf-me-notes-v1', userIdentity: 'me' })
    ).toMatchObject({ status: 'decrypted', value: edit })
  })

  // Claude #1336 R2 probes promoted to the check:portfolio-readings gate.
  it.each([
    ['decrypts to null', null],
    ['decrypts to array', []],
    ['decrypts to legacy string', 'legacy text notes'],
    ['decrypts to wrong field type', { customNotes: 5 }],
    ['riskProfile is not text', { riskProfile: false }],
    ['preferences is not text', { preferences: [] }],
  ])(
    'R2P1 decryptable-but-invalid sidecar (%s) must not cost the only readable plaintext',
    async (_l, bad) => {
      const plainKey = 'pf-me-notes-v1'
      const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
      const only = { customNotes: 'only readable copy' }
      const plainBytes = JSON.stringify(only)
      storage.real.setItem(plainKey, plainBytes)
      storage.real.setItem(
        encryptedKey,
        JSON.stringify(await encryptLocalStorageValue(bad, { userIdentity: 'me', aad: plainKey }))
      )
      const before = await readFieldOutcome({
        portfolioId: 'me',
        field: 'portfolioNotes',
        storage: storage.real,
      })
      expect({ status: before.status, degraded: before.degraded, value: before.value }).toEqual({
        status: 'confirmed',
        degraded: true,
        value: only,
      })
      const { drain, pending } = trackMigrations((key) => key === plainKey)
      const { result } = renderHook(() => useHarness(helpers))
      await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
      expect(pending.length).toBeGreaterThan(0)
      await drain()
      const statuses = await Promise.all(pending)
      const nextBoot = await readFieldOutcome({
        portfolioId: 'me',
        field: 'portfolioNotes',
        storage: storage.real,
      })
      expect({
        migration: statuses.map((s) => s.status),
        nextBootStatus: nextBoot.status,
        nextBootError: nextBoot.errorCode,
        nextBootValue: nextBoot.value,
        plaintext: storage.real.getItem(plainKey),
      }).toMatchObject({ nextBootStatus: 'confirmed', nextBootValue: only, plaintext: null })
      expect(nextBoot.source).toBe('encrypted')
      expect(nextBoot.degraded).toBe(false)
      expect(result.current.state.portfolioNotes).toEqual(only)
    }
  )

  it.each([
    [
      'authentication failure',
      '{"iv":"AAAAAAAAAAAAAAAA","data":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}',
    ],
    ['empty envelope', '{}'],
    ['null envelope', 'null'],
  ])(
    'R2P2 repair %s then switch and export a backup with readable notes',
    async (_label, cipher) => {
      const plainKey = 'pf-me-notes-v1'
      const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
      const only = { customNotes: 'only readable copy' }
      storage.real.setItem(plainKey, JSON.stringify(only))
      storage.real.setItem(encryptedKey, cipher)
      storage.real.setItem('pf-b-notes-v1', JSON.stringify({ customNotes: 'separate b notes' }))
      const { drain } = trackMigrations((key) => key.endsWith('-notes-v1'))
      const { result } = renderHook(() => useHarness(helpers))
      await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
      await drain()
      await act(async () => {
        await result.current.switchPortfolio('b')
      })
      await drain()
      expect(result.current.activePortfolioId).toBe('b')
      // Same composition as exportLocalBackup for a non-active portfolio (liveSnapshot only overrides active b).
      const exported = canonicalizeEncryptedPortfolioStorage(collectPortfolioBackupStorage())
      const imported = new Map(
        Object.entries(exported).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])
      )
      const afterImport = await readFieldOutcome({
        portfolioId: 'me',
        field: 'portfolioNotes',
        storage: { getItem: (k) => (imported.has(k) ? imported.get(k) : null) },
      })
      expect({
        exportedPlainKey: plainKey in exported,
        exportedCipherKey: encryptedKey in exported,
        afterImportStatus: afterImport.status,
        afterImportValue: afterImport.value,
      }).toMatchObject({
        afterImportStatus: 'confirmed',
        afterImportValue: only,
        exportedPlainKey: false,
        exportedCipherKey: true,
      })
      expect(
        await readFieldOutcome({
          portfolioId: 'b',
          field: 'portfolioNotes',
          storage: { getItem: (k) => imported.get(k) ?? null },
        })
      ).toMatchObject({
        status: 'confirmed',
        value: { customNotes: 'separate b notes' },
      })
    }
  )

  it('H5 portfolioReadings transport identity is stable across a no-op rerender', async () => {
    const { result, rerender } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    const before = result.current.portfolioReadings
    rerender()
    expect(result.current.portfolioReadings === before).toBe(true)
  })

  it('H6 owner corrupt plaintext holdings: header summary must not show seed rows while holdings are empty', async () => {
    storage.real.setItem('pf-me-holdings-v2', '{}')
    fetch.mockResolvedValue(response({}, false, 503))
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    const me = result.current.portfolioSummaries.find((p) => p.id === 'me')
    expect({
      legacyHoldings: result.current.state.holdings.length,
      headerHoldingCount: me.holdingCount,
    }).toEqual({ legacyHoldings: 0, headerHoldingCount: 0 })
  })

  it('H7 mixed seed rows: stored user rows must survive reload + one edit without confirmed selection', async () => {
    storage.real.setItem(
      'pf-me-holdings-v2',
      JSON.stringify([
        { code: '2330', name: '台積電', qty: 5, cost: 100, price: 150, __seedFallback: true },
        { code: '9999', name: '使用者新增', qty: 3, cost: 50, price: 60 },
      ])
    )
    fetch.mockResolvedValue(response({}, false, 503))
    const { result, unmount } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    const shownAfterReload = result.current.state.holdings.map((h) => h.code)
    const readingAfterReload = result.current.readingsOwner.getPortfolio('me').fields.holdings
    expect(readingAfterReload.selected).toBeUndefined()
    expect(readingAfterReload.latestAttempt.status).toBe('failed')
    expect(writes.filter((write) => write.key.startsWith('pf-me-holdings-v2'))).toEqual([])
    act(() =>
      result.current.fieldSetters.setHoldings((rows) => [
        ...rows,
        { code: '1101', name: '新成交', qty: 1, cost: 40, price: 41 },
      ])
    )
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    const stored = JSON.parse(storage.real.getItem('pf-me-holdings-v2')).map((h) => h.code)
    expect(result.current.readingsOwner.getPortfolio('me').fields.holdings.selected).toBeUndefined()
    expect(stored).toEqual(['2330', '9999', '1101'])
    expect({ shownAfterReload, storedHasUserRow: stored.includes('9999') }).toEqual({
      shownAfterReload: ['2330', '9999'],
      storedHasUserRow: true,
    })
    expect(JSON.parse(storage.real.getItem('pf-me-holdings-v2'))[0].__seedFallback).toBe(true)
    unmount()
    const remount = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(remount.result.current.state.ready).toBe(true))
    expect(remount.result.current.state.holdings.map((row) => row.code)).toEqual([
      '2330',
      '9999',
      '1101',
    ])
    expect(
      remount.result.current.readingsOwner.getPortfolio('me').fields.holdings.selected
    ).toBeUndefined()
  })
  it('H7-cloud fresh device displays mixed user rows without failure writeback, then explicit edit preserves them', async () => {
    storage.real.removeItem('pf-me-holdings-v2')
    const mixed = [
      { code: '2330', name: '台積電', qty: 5, cost: 100, price: 150, __seedFallback: true },
      { code: '9999', name: '使用者新增', qty: 3, cost: 50, price: 60 },
    ]
    fetch.mockImplementation(async (url, options) => {
      const action = options?.body ? JSON.parse(options.body).action : ''
      if (action === 'load-holdings') return response({ holdings: mixed, version: 'v9' })
      if (action === 'load-events') return response({ events: [] })
      if (String(url).includes('action=history')) return response({ history: [] })
      if (String(url).includes('research')) return response({ reports: [] })
      return response({ brain: null, ok: true, version: 'v2' })
    })
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    expect(result.current.state.holdings.map((row) => row.code)).toEqual(['2330', '9999'])
    const reading = result.current.readingsOwner.getPortfolio('me').fields.holdings
    expect(reading.latestAttempt).toMatchObject({ status: 'failed', errorCode: 'seed-fallback' })
    expect(reading.selected).toBeUndefined()
    expect(storage.real.getItem('pf-me-holdings-v2')).toBeNull()
    expect(writes.filter((write) => write.key.startsWith('pf-me-holdings-v2'))).toEqual([])
    act(() =>
      result.current.fieldSetters.setHoldings((rows) => [
        ...rows,
        { code: '1101', name: '新成交', qty: 1, cost: 40, price: 41 },
      ])
    )
    await waitFor(() => expect(storage.real.getItem('pf-me-holdings-v2')).not.toBeNull())
    expect(JSON.parse(storage.real.getItem('pf-me-holdings-v2')).map((row) => row.code)).toEqual([
      '2330',
      '9999',
      '1101',
    ])
    expect(result.current.readingsOwner.getPortfolio('me').fields.holdings.selected).toBeUndefined()
  })

  it('H7-adopt explicit cloud adoption replaces retained selection and survives switching without seed certification', async () => {
    storage.real.setItem(
      'pf-me-holdings-v2',
      JSON.stringify([{ code: '1111', name: '原本本機持倉', qty: 1, cost: 10, price: 11 }])
    )
    const mixed = [
      { code: '2330', name: '台積電', qty: 5, cost: 100, price: 150, __seedFallback: true },
      { code: '9999', name: '使用者新增', qty: 3, cost: 50, price: 60 },
    ]
    fetch.mockImplementation(async (url, options) => {
      await new Promise((resolve) => setTimeout(resolve, 0))
      const action = options?.body ? JSON.parse(options.body).action : ''
      if (action === 'load-holdings') return response({ holdings: mixed, version: 'v9' })
      if (action === 'load-events') return response({ events: [] })
      if (String(url).includes('action=history')) return response({ history: [] })
      if (String(url).includes('research')) return response({ reports: [] })
      return response({ brain: null, ok: true, version: 'v2' })
    })
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    expect(result.current.state.holdings.map((row) => row.code)).toEqual(['1111'])
    await act(async () => {
      const adopted = await result.current.holdingsSyncActions.adoptCloudHoldings()
      expect(adopted.status).toBe('adopted')
    })
    expect(result.current.state.holdings.map((row) => row.code)).toEqual(['2330', '9999'])
    expect(result.current.readingsOwner.getPortfolio('me').fields.holdings.selected).toBeUndefined()
    await act(async () => {
      await result.current.switchPortfolio('b')
    })
    await act(async () => {
      await result.current.switchPortfolio('me')
    })
    expect(result.current.state.holdings.map((row) => row.code)).toEqual(['2330', '9999'])
    const stored = JSON.parse(storage.real.getItem('pf-me-holdings-v2'))
    expect(stored.map((row) => row.code)).toEqual(['2330', '9999'])
    expect(stored[0].__seedFallback).toBe(true)
    expect(result.current.readingsOwner.getPortfolio('me').fields.holdings.selected).toBeUndefined()
  })

  it('H7-retained a failed cross-tab read preserves selected without writing it over new mixed rows', async () => {
    fetch.mockResolvedValue(response({}, false, 503))
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    const selected = result.current.readingsOwner.getPortfolio('me').fields.holdings.selected
    const key = 'pf-me-holdings-v2'
    const raw = JSON.stringify([
      { code: '2330', qty: 5, cost: 100, price: 150, __seedFallback: true },
      { code: '9999', qty: 3, cost: 50, price: 60 },
    ])
    storage.real.setItem(key, raw)
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key }))
      await new Promise((resolve) => setTimeout(resolve, 80))
    })
    writes.length = 0
    await act(async () => {
      await result.current.switchPortfolio('b')
    })
    await act(async () => {
      await result.current.switchPortfolio('me')
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(result.current.readingsOwner.getPortfolio('me').fields.holdings.selected).toBe(selected)
    expect(result.current.readingsOwner.getPortfolio('me').fields.holdings.projectionKind).toBe(
      'failed-projection'
    )
    expect(storage.real.getItem(key)).toBe(raw)
    expect(writes.filter((write) => write.key.startsWith(key))).toEqual([])
    expect(result.current.state.holdings.map((row) => row.code)).toEqual(['2330', '9999'])
    act(() =>
      result.current.fieldSetters.setHoldings((rows) => [
        ...rows,
        { code: '1101', qty: 1, cost: 40, price: 41 },
      ])
    )
    await waitFor(() =>
      expect(JSON.parse(storage.real.getItem(key)).map((row) => row.code)).toEqual([
        '2330',
        '9999',
        '1101',
      ])
    )
    expect(result.current.readingsOwner.getPortfolio('me').fields.holdings.selected).toBeUndefined()
  })

  it('H7-transport a no-bytes HTTP failure preserves confirmed local automatic writer permission', async () => {
    fetch.mockResolvedValue(response({}, false, 503))
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    expect(result.current.readingsOwner.canPersist('me', 'holdings')).toBe(true)
    expect(
      result.current.readingsOwner.getPortfolio('me').fields.holdings.latestAttempt.status
    ).toBe('failed')
    act(() => {
      result.current.rawSetters.setHoldings((rows) => rows.map((row) => ({ ...row, price: 177 })))
      result.current.rawSetters.setNewsEvents((rows) => [
        ...rows,
        { id: 'raw-auto-local', title: '合成本機事件' },
      ])
    })
    await waitFor(() =>
      expect(JSON.parse(storage.real.getItem('pf-me-holdings-v2'))[0].price).toBe(177)
    )
    await waitFor(() =>
      expect(
        JSON.parse(storage.real.getItem('pf-me-news-events-v1')).some(
          (row) => row.id === 'raw-auto-local'
        )
      ).toBe(true)
    )
  })

  it('H7-edited a no-bytes failed adoption preserves explicit edit permission for automatic price writes', async () => {
    fetch.mockResolvedValue(response({}, false, 503))
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    const key = 'pf-me-holdings-v2'
    act(() =>
      result.current.fieldSetters.setHoldings((rows) => [
        ...rows,
        { code: '1101', name: '新成交', qty: 1, cost: 40, price: 41 },
      ])
    )
    await waitFor(() =>
      expect(JSON.parse(storage.real.getItem(key)).map((row) => row.code)).toEqual(['2330', '1101'])
    )
    expect(result.current.readingsOwner.getPortfolio('me').fields.holdings.projectionKind).toBe(
      'edited'
    )
    await act(async () => {
      expect((await result.current.holdingsSyncActions.adoptCloudHoldings()).status).toBe(
        'deferred'
      )
    })
    const reading = result.current.readingsOwner.getPortfolio('me').fields.holdings
    expect(reading.latestAttempt.status).toBe('failed')
    expect(reading.latestAttempt.value).toBeUndefined()
    expect(reading.latestAttempt.attempts).toBeUndefined()
    expect(reading.projectionKind, 'H7-edited: no-bytes failure preserves edit permission').toBe(
      'confirmed'
    )
    expect(result.current.readingsOwner.canPersist('me', 'holdings')).toBe(true)
    writes.length = 0
    act(() =>
      result.current.rawSetters.setHoldings((rows) => rows.map((row) => ({ ...row, price: 77 })))
    )
    await waitFor(() =>
      expect(JSON.parse(storage.real.getItem(key)).map((row) => row.price)).toEqual([77, 77])
    )
    expect(JSON.parse(storage.real.getItem(key)).map((row) => row.code)).toEqual(['2330', '1101'])
    expect(writes.filter((write) => write.key.startsWith(key)).length).toBeGreaterThan(0)
  })

  it('H7-invalid retained selection cannot authorize overwriting observed invalid local rows without a carrier', async () => {
    fetch.mockResolvedValue(response({}, false, 503))
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    const selected = result.current.readingsOwner.getPortfolio('me').fields.holdings.selected
    expect(selected.status).toBe('confirmed')
    await act(async () => {
      await result.current.switchPortfolio('b')
    })
    const key = 'pf-me-holdings-v2'
    const raw = JSON.stringify([{ code: '9999', qty: 3, cost: 50, price: 60 }, null])
    storage.real.setItem(key, raw)
    writes.length = 0
    await act(async () => {
      await result.current.switchPortfolio('me')
    })
    act(() =>
      result.current.rawSetters.setHoldings((rows) => rows.map((row) => ({ ...row, price: 66 })))
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    const reading = result.current.readingsOwner.getPortfolio('me').fields.holdings
    expect(reading.selected).toBe(selected)
    expect(reading.latestAttempt).toMatchObject({ status: 'failed', errorCode: 'invalid-row' })
    expect(reading.latestAttempt.value).toBeUndefined()
    expect(reading.projectionKind).toBe('failed-projection')
    expect(result.current.readingsOwner.canPersist('me', 'holdings')).toBe(false)
    expect(storage.real.getItem(key)).toBe(raw)
    expect(writes.filter((write) => write.key.startsWith(key))).toEqual([])
  })

  it('H7-revoked a failed adoption cannot reauthorize automatic writing of a local carrier', async () => {
    fetch.mockResolvedValue(response({}, false, 503))
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    const selected = result.current.readingsOwner.getPortfolio('me').fields.holdings.selected
    await act(async () => {
      await result.current.switchPortfolio('b')
    })
    const key = 'pf-me-holdings-v2'
    const raw = JSON.stringify([
      { code: '2330', qty: 5, cost: 100, price: 150, __seedFallback: true },
      { code: '9999', qty: 3, cost: 50, price: 60 },
    ])
    storage.real.setItem(key, raw)
    await act(async () => {
      await result.current.switchPortfolio('me')
    })
    expect(result.current.state.holdings.map((row) => row.code)).toEqual(['2330', '9999'])
    expect(result.current.readingsOwner.canPersist('me', 'holdings')).toBe(false)
    writes.length = 0
    await act(async () => {
      expect((await result.current.holdingsSyncActions.adoptCloudHoldings()).status).toBe(
        'deferred'
      )
    })
    act(() =>
      result.current.rawSetters.setHoldings((rows) => rows.map((row) => ({ ...row, price: 88 })))
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    const reading = result.current.readingsOwner.getPortfolio('me').fields.holdings
    expect(reading.selected).toBe(selected)
    expect(reading.latestAttempt.status).toBe('failed')
    expect(reading.projectionKind).toBe('failed-projection')
    expect(result.current.readingsOwner.canPersist('me', 'holdings')).toBe(false)
    expect(storage.real.getItem(key)).toBe(raw)
    expect(writes.filter((write) => write.key.startsWith(key))).toEqual([])
  })

  it('H7-corrupt an edited seed projection cannot authorize writing a later corrupt local read', async () => {
    storage.real.setItem(
      'pf-me-holdings-v2',
      JSON.stringify([
        { code: '2330', qty: 1, cost: 100, price: 150, __seedFallback: true },
        { code: '9999', qty: 3, cost: 50, price: 60 },
      ])
    )
    fetch.mockResolvedValue(response({}, false, 503))
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    act(() =>
      result.current.fieldSetters.setHoldings((rows) => [
        ...rows,
        { code: '1101', qty: 1, cost: 40, price: 41 },
      ])
    )
    await act(async () => {
      await result.current.switchPortfolio('b')
    })
    storage.real.setItem('pf-me-holdings-v2', '{bad')
    writes.length = 0
    await act(async () => {
      await result.current.switchPortfolio('me')
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    const reading = result.current.readingsOwner.getPortfolio('me').fields.holdings
    expect(reading).toMatchObject({
      projectionKind: 'failed-projection',
      latestAttempt: {
        status: 'failed',
        errorCode: 'invalid-json',
      },
    })
    expect(result.current.state.holdings).toEqual([])
    expect(storage.real.getItem('pf-me-holdings-v2')).toBe('{bad')
    expect(writes.filter((write) => write.key.startsWith('pf-me-holdings-v2'))).toEqual([])
  })

  it('H8 functional edit queued after a raw functional update in the same batch keeps both', async () => {
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    act(() => {
      result.current.rawSetters.setHoldings((rows) => rows.map((h) => ({ ...h, price: 777 })))
      result.current.fieldSetters.setHoldings((rows) => [
        ...rows,
        { code: '1101', name: '新成交', qty: 1, cost: 40 },
      ])
    })
    expect(result.current.state.holdings.map((h) => `${h.code}:${h.price ?? ''}`)).toEqual([
      '2330:777',
      '1101:',
    ])
  })
  it('H8-control same batch through raw setters (HEAD workflow setters) keeps both', async () => {
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    act(() => {
      result.current.rawSetters.setHoldings((rows) => rows.map((h) => ({ ...h, price: 777 })))
      result.current.rawSetters.setHoldings((rows) => [
        ...rows,
        { code: '1101', name: '新成交', qty: 1, cost: 40 },
      ])
    })
    expect(result.current.state.holdings.map((h) => `${h.code}:${h.price ?? ''}`)).toEqual([
      '2330:777',
      '1101:',
    ])
  })
  // R3P1: the hook's validator wiring must never replace an App-readable sidecar.
  it.each([
    ['newer text', { customNotes: 'newer cipher' }],
    ['legit empty record', {}],
    ['empty text', { customNotes: '' }],
  ])(
    'R3P1 App-readable sidecar (%s) beside stale plaintext survives boot migration',
    async (_l, newer) => {
      const plainKey = 'pf-me-notes-v1'
      const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
      const stalePlain = JSON.stringify({ customNotes: 'stale plain' })
      storage.real.setItem(plainKey, stalePlain)
      storage.real.setItem(
        encryptedKey,
        JSON.stringify(await encryptLocalStorageValue(newer, { userIdentity: 'me', aad: plainKey }))
      )
      const cipher = storage.real.getItem(encryptedKey)
      const before = await readFieldOutcome({
        portfolioId: 'me',
        field: 'portfolioNotes',
        storage: storage.real,
      })
      expect({ status: before.status, source: before.source, value: before.value }).toEqual({
        status: 'confirmed',
        source: 'encrypted',
        value: newer,
      })
      const { drain, pending } = trackMigrations((key) => key === plainKey)
      const { result } = renderHook(() => useHarness(helpers))
      await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
      expect(pending.length).toBeGreaterThan(0)
      await drain()
      const nextBoot = await readFieldOutcome({
        portfolioId: 'me',
        field: 'portfolioNotes',
        storage: storage.real,
      })
      expect({
        cipherUnchanged: storage.real.getItem(encryptedKey) === cipher,
        plaintext: storage.real.getItem(plainKey),
        nextBootStatus: nextBoot.status,
        nextBootValue: nextBoot.value,
      }).toEqual({
        cipherUnchanged: true,
        plaintext: null,
        nextBootStatus: 'confirmed',
        nextBootValue: newer,
      })
    }
  )

  // R3P2 (premise probe for Codex's rebuttal): App read the sidecar fine at boot, then the
  // migration's own decrypt fails once. If "decrypt failure may be transient" is the premise,
  // replacing on that failure must not overwrite the App-readable newer sidecar.
  it('R3P2 transient migration decrypt failure must not overwrite an App-readable newer sidecar', async () => {
    const plainKey = 'pf-me-notes-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
    const newer = { customNotes: 'newer cipher' }
    const stalePlain = JSON.stringify({ customNotes: 'stale plain' })
    storage.real.setItem(plainKey, stalePlain)
    storage.real.setItem(
      encryptedKey,
      JSON.stringify(await encryptLocalStorageValue(newer, { userIdentity: 'me', aad: plainKey }))
    )
    const originalCipher = storage.real.getItem(encryptedKey)
    let failNext = false
    let injected = 0
    const decrypt = webcrypto.subtle.decrypt.bind(webcrypto.subtle)
    vi.spyOn(webcrypto.subtle, 'decrypt').mockImplementation(async (...args) => {
      if (failNext) {
        failNext = false
        injected += 1
        throw new DOMException('transient decrypt failure', 'OperationError')
      }
      return decrypt(...args)
    })
    const pending = []
    const migrate = localCrypto.migratePortfolioField
    vi.spyOn(localCrypto, 'migratePortfolioField').mockImplementation((options) => {
      if (options.plainKey === plainKey) failNext = true
      const promise = migrate(options)
      if (options.plainKey === plainKey) pending.push(promise)
      return promise
    })
    const { result } = renderHook(() => useHarness(helpers))
    await waitFor(() => expect(result.current.state.cloudSync).toBe(true))
    await act(async () => {
      await Promise.allSettled(pending)
    })
    const statuses = (await Promise.allSettled(pending)).map(
      (s) => s.value?.status ?? s.reason?.message
    )
    const nextBoot = await readFieldOutcome({
      portfolioId: 'me',
      field: 'portfolioNotes',
      storage: storage.real,
    })
    expect(pending.length).toBeGreaterThan(0)
    expect(statuses).toEqual(['plaintext-retained'])
    expect(storage.real.getItem(encryptedKey)).toBe(originalCipher)
    expect(storage.real.getItem(plainKey)).toBe(stalePlain)
    expect(nextBoot.status).toBe('confirmed')
    expect(nextBoot.source).toBe('encrypted')
    expect(injected).toBe(1)
    expect(result.current.state.portfolioNotes).toEqual(newer)
    expect(nextBoot.value).toEqual(newer)
  })
})
