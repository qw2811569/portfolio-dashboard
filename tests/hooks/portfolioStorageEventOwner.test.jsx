import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePortfolioPersistence } from '../../src/hooks/usePortfolioPersistence.js'
import * as cryptoFields from '../../src/lib/localStorageCrypto.js'
import * as readings from '../../src/lib/portfolioReadings.js'
import * as realtime from '../../src/lib/portfolioRealtimeSync.js'
import { createPortfolioReadingsOwner } from '../../src/hooks/usePortfolioReadingsRuntime.js'
import {
  normalizeAnalysisHistoryEntries,
  normalizeDailyReportEntry,
} from '../../src/lib/reportUtils.js'
import { createReportStorage } from '../support/dailyReportStorage.mjs'

const KEY = 'pf-me-analysis-history-v1'
const history = [{ id: 'new-history', aiInsight: 'confirmed event' }]
const initial = [{ id: 'initial-history', aiInsight: 'keep projection' }]
const snap = () =>
  Object.fromEntries(
    Array.from({ length: localStorage.length }, (_, i) => {
      const k = localStorage.key(i)
      return [k, localStorage.getItem(k)]
    })
  )
const deferred = () => {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}
function props(overrides = {}) {
  return {
    activePortfolioId: 'me',
    canPersistPortfolioData: false,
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
    normalizeHoldings: vi.fn((r) => r),
    savePortfolioData: vi.fn(),
    buildHoldingDossiers: vi.fn(() => []),
    applyMarketQuotesToHoldings: vi.fn((r) => r),
    normalizeHoldingDossiers: vi.fn((r) => r || []),
    normalizeAnalysisHistoryEntries: vi.fn((r) => r),
    normalizeDailyReportEntry: vi.fn((r) => r),
    readSyncAt: vi.fn().mockReturnValue(0),
    writeSyncAt: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  realtime.__resetPortfolioRealtimeSyncForTests()
  vi.stubGlobal('localStorage', createReportStorage())
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({}) }))
  )
})
afterEach(() => {
  realtime.__resetPortfolioRealtimeSyncForTests()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function harness(owner = null) {
  const callbacks = []
  const completions = []
  const startedReads = []
  const add = window.addEventListener.bind(window)
  const remove = window.removeEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation((type, callback, options) => {
    if (type !== 'storage') return add(type, callback, options)
    const wrapped = (event) => {
      const done = callback(event)
      completions.push(done)
      return done
    }
    callbacks.push([callback, wrapped])
    return add(type, wrapped, options)
  })
  vi.spyOn(window, 'removeEventListener').mockImplementation((type, callback, options) =>
    remove(type, callbacks.find(([original]) => original === callback)?.[1] || callback, options)
  )
  const reader = cryptoFields.readPortfolioFieldWithMigration
  const read = vi
    .spyOn(cryptoFields, 'readPortfolioFieldWithMigration')
    .mockImplementation((args) => {
      const done = reader(args)
      startedReads.push(done)
      return done
    })
  const ownerRead = vi.spyOn(readings, 'readFieldOutcome')
  const broadcast = vi.spyOn(realtime, 'broadcastPortfolioFieldSync')
  const p = props({
    readingsOwner: owner,
    canPersistPortfolioData: true,
    normalizeAnalysisHistoryEntries,
    normalizeDailyReportEntry,
  })
  const projected = p.setAnalysisHistory
  const rendered = renderHook(() => {
    const [value, setValue] = useState(initial)
    usePortfolioPersistence({
      ...p,
      analysisHistory: value,
      setAnalysisHistory: (next) => {
        projected(next)
        setValue(next)
      },
    })
    return value
  })
  const drain = async (promises) => {
    let from = 0
    while (from < promises.length) {
      const batch = promises.slice(from)
      from += batch.length
      const results = await Promise.allSettled(batch)
      const failure = results.find((r) => r.status === 'rejected')
      if (failure) throw failure.reason
    }
  }
  const settle = () =>
    act(async () => {
      await drain(startedReads)
      await drain(completions)
    })
  const dispatch = async (key, newValue) => {
    const count = completions.length
    act(() => window.dispatchEvent(new StorageEvent('storage', { key, newValue })))
    expect(completions.length).toBeGreaterThan(count)
    if (key === KEY || key === KEY + '.encrypted' || key === 'pf-me-daily-report-v1')
      expect(completions.at(-1)).toBeInstanceOf(Promise)
    await settle()
  }
  const counts = () => [
    read.mock.calls.length,
    ownerRead.mock.calls.length,
    projected.mock.calls.length,
    p.setAnalysisHistoryStatus.mock.calls.length,
    p.setDailyReport.mock.calls.length,
    p.savePortfolioData.mock.calls.length,
    p.writeSyncAt.mock.calls.length,
    broadcast.mock.calls.length,
    fetch.mock.calls.length,
    Object.keys(p.cloudSaveTimersRef.current).length,
  ]
  return { ...rendered, settle, dispatch, counts, projected, completions }
}

describe('#1370 history storage event owner guard', () => {
  for (const cell of [
    'plain-crypto',
    'cipher-crypto',
    'cipher-no-crypto',
    'empty-envelope',
    'deleted',
    'deleted-encrypted',
  ])
    it(`no owner ignores ${cell} before reading, migrating or projecting`, async () => {
      const h = harness()
      await h.settle()
      let eventKey = KEY
      let raw = null
      if (cell === 'plain-crypto') raw = JSON.stringify(history)
      if (cell.startsWith('cipher')) {
        eventKey += '.encrypted'
        raw = JSON.stringify(
          await cryptoFields.encryptLocalStorageValue(history, { userIdentity: 'me', aad: KEY })
        )
      }
      if (cell === 'deleted-encrypted') eventKey += '.encrypted'
      if (cell === 'empty-envelope') {
        eventKey += '.encrypted'
        raw = '{}'
      }
      if (raw !== null) localStorage.setItem(eventKey, raw)
      if (cell === 'cipher-no-crypto') vi.stubGlobal('crypto', {})
      const before = snap()
      const counts = h.counts()
      const write = vi.spyOn(localStorage, 'setItem')
      const remove = vi.spyOn(localStorage, 'removeItem')
      const encrypt = vi.spyOn(webcrypto.subtle, 'encrypt')
      await h.dispatch(eventKey, raw)
      expect(h.result.current).toEqual(initial)
      expect(h.counts()).toEqual(counts)
      expect(snap()).toEqual(before)
      expect(write).not.toHaveBeenCalled()
      expect(remove).not.toHaveBeenCalled()
      expect(encrypt).not.toHaveBeenCalled()
    })
  it('owner positive control uses the same listener and payload, with a deferred completion barrier', async () => {
    const owner = createPortfolioReadingsOwner()
    owner.begin('me', ['analysisHistory'], { foreground: true })
    const h = harness(owner)
    await h.settle()
    const raw = JSON.stringify(
      await cryptoFields.encryptLocalStorageValue(history, { userIdentity: 'me', aad: KEY })
    )
    localStorage.setItem(KEY + '.encrypted', raw)
    const before = snap()
    const counts = h.counts()
    const gate = deferred()
    const decrypt = webcrypto.subtle.decrypt.bind(webcrypto.subtle)
    let entered
    const entering = new Promise((r) => {
      entered = r
    })
    vi.spyOn(webcrypto.subtle, 'decrypt').mockImplementation(async (...args) => {
      entered()
      await gate.promise
      return decrypt(...args)
    })
    let finished = false
    const event = h.dispatch(KEY + '.encrypted', raw).then(() => {
      finished = true
    })
    await entering
    expect(finished).toBe(false)
    expect(h.projected.mock.calls.length).toBe(counts[2])
    gate.resolve()
    await event
    expect(h.result.current).toMatchObject(history)
    expect(h.projected.mock.calls.length).toBeGreaterThan(counts[2])
    expect(owner.getPortfolio('me').fields.analysisHistory.projectionKind).toBe('external')
    expect(snap()).toEqual(before)
    expect(h.counts()[5]).toBe(counts[5])
  })
  it('owner valid plaintext event projects confirmed history without echo', async () => {
    const owner = createPortfolioReadingsOwner()
    owner.begin('me', ['analysisHistory'], { foreground: true })
    const h = harness(owner)
    await h.settle()
    localStorage.setItem(KEY, JSON.stringify(history))
    const before = snap()
    const saves = h.counts()[5]
    await h.dispatch(KEY, JSON.stringify(history))
    expect(h.result.current).toMatchObject(history)
    expect(owner.getPortfolio('me').fields.analysisHistory.projectionKind).toBe('external')
    expect(snap()).toEqual(before)
    expect(h.counts()[5]).toBe(saves)
  })
  it('foreign and unrelated keys keep state; dailyReport still reaches its reader without owner', async () => {
    const h = harness()
    await h.settle()
    const counts = h.counts()
    await h.dispatch('pf-foreign-analysis-history-v1', JSON.stringify(history))
    await h.dispatch('unrelated', '{}')
    expect(h.counts()).toEqual(counts)
    expect(h.result.current).toEqual(initial)
    localStorage.setItem(
      'pf-me-daily-report-v1',
      JSON.stringify({ id: 'daily-positive', aiInsight: 'daily still consumed' })
    )
    await h.dispatch('pf-me-daily-report-v1', '{}')
    expect(h.counts()[0]).toBeGreaterThan(counts[0])
    expect(h.counts()[4]).toBeGreaterThan(counts[4])
    expect(h.result.current).toEqual(initial)
  })
})
