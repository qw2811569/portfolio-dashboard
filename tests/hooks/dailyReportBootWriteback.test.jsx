import { createReportStorage } from '../support/dailyReportStorage.mjs'
import { act, renderHook, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDailyReportState } from '../../src/hooks/useDailyReportState.js'
import { usePortfolioPersistence } from '../../src/hooks/usePortfolioPersistence.js'
import { savePortfolioData } from '../../src/lib/portfolioUtils.js'
import {
  writeEncryptedPortfolioField,
  readPortfolioFieldWithMigration,
} from '../../src/lib/localStorageCrypto.js'

const key = (pid) => `pf-${pid}-daily-report-v1`
const old = { id: 'old', date: '2026-10-08' }
const newer = { id: 'newer', date: '2026-10-09' }
function props(overrides = {}) {
  return {
    activePortfolioId: 'me',
    canPersistPortfolioData: true,
    canUseCloud: false,
    tab: 'holdings',
    holdings: null,
    holdingDossiers: [],
    marketPriceCache: { prices: {} },
    cloudSyncStateRef: { current: { enabled: false, syncedAt: 0 } },
    cloudSaveTimersRef: { current: {} },
    savePortfolioData,
    normalizeAnalysisHistoryEntries: (v) => v || [],
    normalizeDailyReportEntry: (v) => v,
    normalizeHoldingDossiers: (v) => v || [],
    buildHoldingDossiers: () => [],
    applyMarketQuotesToHoldings: (v) => v,
    setHoldingDossiers: vi.fn(),
    setAnalysisHistory: vi.fn(),
    setAnalysisHistoryStatus: vi.fn(),
    setResearchHistory: vi.fn(),
    setResearchHistoryStatus: vi.fn(),
    readSyncAt: () => 0,
    writeSyncAt: vi.fn(),
    ...overrides,
  }
}
beforeEach(() => {
  vi.stubGlobal('localStorage', createReportStorage())
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
function harness({ pid = 'me', enabled = true, identity, analysisHistory }) {
  identity.current = pid
  const report = useDailyReportState(identity)
  usePortfolioPersistence(
    props({ activePortfolioId: pid, canPersistPortfolioData: enabled, analysisHistory, ...report })
  )
  return report
}

describe('#1356 committed provenance', () => {
  for (const storageKind of ['plain', 'cipher']) {
    it(`boot and switch-in projection preserve newer ${storageKind} bytes`, async () => {
      const identity = { current: 'me' }
      const { result, rerender } = renderHook(harness, {
        initialProps: { pid: 'me', enabled: false, identity },
      })
      for (const pid of ['me', 'b', 'me']) {
        act(() => {
          rerender({ pid, enabled: false, identity })
          result.current.setDailyReport(old)
        })
        if (storageKind === 'cipher')
          await writeEncryptedPortfolioField({
            plainKey: key(pid),
            userIdentity: pid,
            value: newer,
          })
        else localStorage.setItem(key(pid), JSON.stringify(newer))
        const expected = {
          plain: localStorage.getItem(key(pid)),
          cipher: localStorage.getItem(key(pid) + '.encrypted'),
        }
        act(() => rerender({ pid, enabled: true, identity }))
        expect(localStorage.getItem(key(pid))).toBe(expected.plain)
        expect(localStorage.getItem(key(pid) + '.encrypted')).toBe(expected.cipher)
        expect(
          (await readPortfolioFieldWithMigration({ plainKey: key(pid), userIdentity: pid })).value
        ).toEqual(newer)
      }
    })
  }
  it('local generation/update/empty clears persist once; projection and noop do not inherit authority', async () => {
    const identity = { current: 'me' }
    const { result, rerender } = renderHook(harness, {
      initialProps: { identity, pid: 'me' },
      wrapper: StrictMode,
    })
    act(() => result.current.setDailyReport(old))
    act(() => result.current.setLocalDailyReport((prev) => prev))
    expect(localStorage.getItem(key('me'))).toBeNull()
    act(() => result.current.setLocalDailyReport(newer))
    expect(JSON.parse(localStorage.getItem(key('me')))).toEqual(newer)
    act(() =>
      result.current.setLocalDailyReport((prev) => ({ ...prev, aiInsight: 'local update' }))
    )
    expect(JSON.parse(localStorage.getItem(key('me'))).aiInsight).toBe('local update')
    const committed = result.current.dailyReport
    localStorage.setItem(key('me'), JSON.stringify({ ...newer, id: 'foreign' }))
    act(() => rerender({ identity, pid: 'me', enabled: false }))
    act(() => rerender({ identity, pid: 'me', enabled: true }))
    expect(JSON.parse(localStorage.getItem(key('me'))).id).toBe('foreign')
    act(() => result.current.setDailyReport(committed))
    expect(JSON.parse(localStorage.getItem(key('me'))).id).toBe('foreign')
    act(() => result.current.setLocalDailyReport(null))
    expect(localStorage.getItem(key('me'))).toBe('null')
  })
  it('uncommitted A update cannot be persisted under B', () => {
    const identity = { current: 'me' }
    const { result, rerender } = renderHook(harness, {
      initialProps: { identity, pid: 'me', enabled: false },
    })
    act(() => result.current.setLocalDailyReport(newer))
    act(() => rerender({ identity, pid: 'b', enabled: true }))
    expect(localStorage.getItem(key('b'))).toBeNull()
    expect(localStorage.getItem(key('me'))).toBeNull()
  })
  for (const damage of ['{}', 'gcm', 'no-crypto']) {
    it(`unreadable encrypted-key event ${damage} never projects envelope as report`, async () => {
      const identity = { current: 'me' }
      const { result } = renderHook(harness, { initialProps: { identity, pid: 'me' } })
      let cipher = '{}'
      if (damage !== '{}') {
        const crypto = await import('../../src/lib/localStorageCrypto.js')
        cipher = JSON.stringify(
          await crypto.encryptLocalStorageValue(newer, {
            userIdentity: damage === 'gcm' ? 'wrong' : 'me',
            aad: key('me'),
          })
        )
      }
      if (damage === 'no-crypto') vi.stubGlobal('crypto', {})
      localStorage.setItem(key('me') + '.encrypted', cipher)
      const crypto = await import('../../src/lib/localStorageCrypto.js')
      const reader = vi.spyOn(crypto, 'readPortfolioFieldWithMigration')
      act(() =>
        window.dispatchEvent(
          new StorageEvent('storage', { key: key('me') + '.encrypted', newValue: cipher })
        )
      )
      await waitFor(() => expect(reader).toHaveBeenCalled())
      await act(async () => {
        await reader.mock.results[0].value
      })
      expect(result.current.dailyReport).toBeNull()
      expect(localStorage.getItem(key('me'))).toBeNull()
      expect(localStorage.getItem(key('me') + '.encrypted')).toBe(cipher)
    })
  }
  it('storage event migration completes without an echo deleting its ciphertext', async () => {
    const identity = { current: 'me' }
    const { result } = renderHook(harness, { initialProps: { identity, pid: 'me' } })
    const crypto = await import('../../src/lib/localStorageCrypto.js')
    const reader = vi.spyOn(crypto, 'readPortfolioFieldWithMigration')
    localStorage.setItem(key('me'), JSON.stringify(newer))
    act(() =>
      window.dispatchEvent(
        new StorageEvent('storage', { key: key('me'), newValue: JSON.stringify(newer) })
      )
    )
    await waitFor(() => expect(reader).toHaveBeenCalled())
    const migration = await reader.mock.results[0].value
    expect(migration).toMatchObject({
      status: 'plaintext',
      migrationStatus: 'migrated',
      value: newer,
    })
    await waitFor(() => expect(result.current.dailyReport?.id).toBe(newer.id))
    const cipher = localStorage.getItem(key('me') + '.encrypted')
    expect(cipher).not.toBeNull()
    expect(localStorage.getItem(key('me'))).toBeNull()
    expect(
      (await readPortfolioFieldWithMigration({ plainKey: key('me'), userIdentity: 'me' })).value
    ).toEqual(newer)
    expect(localStorage.getItem(key('me') + '.encrypted')).toBe(cipher)
  })
})

function deferred() {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}

async function pauseStorageRead(value = newer) {
  await writeEncryptedPortfolioField({ plainKey: key('me'), userIdentity: 'me', value })
  const started = deferred()
  const release = deferred()
  const original = webcrypto.subtle.decrypt.bind(webcrypto.subtle)
  vi.spyOn(webcrypto.subtle, 'decrypt').mockImplementation(async (...args) => {
    const decrypted = await original(...args)
    started.resolve()
    await release.promise
    return decrypted
  })
  const crypto = await import('../../src/lib/localStorageCrypto.js')
  const reader = vi.spyOn(crypto, 'readPortfolioFieldWithMigration')
  act(() =>
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: key('me') + '.encrypted',
        newValue: localStorage.getItem(key('me') + '.encrypted'),
      })
    )
  )
  await started.promise
  return async () => {
    await act(async () => {
      release.resolve()
      await Promise.all(reader.mock.results.map((result) => result.value))
    })
  }
}

describe('#1356 listener scope and proactive migration', () => {
  it('P1 storage read for A resolving after switch to B never projects A on B', async () => {
    const identity = { current: 'me' }
    const { result, rerender } = renderHook(harness, { initialProps: { identity, pid: 'me' } })
    const finish = await pauseStorageRead()
    const b = { id: 'b-own', date: '2026-10-09' }
    act(() => {
      rerender({ identity, pid: 'b' })
      result.current.setDailyReport(b)
    })
    await finish()
    expect(result.current.dailyReport).toEqual(b)
    expect(localStorage.getItem(key('b'))).toBeNull()
    expect(localStorage.getItem(key('b') + '.encrypted')).toBeNull()
  })
  it('P2 same-portfolio read survives an unrelated analysisHistory rerender', async () => {
    const identity = { current: 'me' }
    const { result, rerender } = renderHook(harness, { initialProps: { identity, pid: 'me' } })
    const finish = await pauseStorageRead()
    act(() => rerender({ identity, pid: 'me', analysisHistory: [] }))
    await finish()
    expect(result.current.dailyReport).toEqual(newer)
  })
  it('old A read stays cancelled after switching A to B and back to A', async () => {
    const identity = { current: 'me' }
    const { result, rerender } = renderHook(harness, { initialProps: { identity, pid: 'me' } })
    const finish = await pauseStorageRead()
    act(() => rerender({ identity, pid: 'b' }))
    const returnedA = { id: 'returned-a', date: '2026-10-09' }
    act(() => {
      rerender({ identity, pid: 'me' })
      result.current.setDailyReport(returnedA)
    })
    await finish()
    expect(result.current.dailyReport).toEqual(returnedA)
  })
  it('unmounted listener never calls the projection setter after decrypt resolves', async () => {
    const setDailyReport = vi.fn()
    const { unmount } = renderHook(() =>
      usePortfolioPersistence(
        props({
          dailyReport: null,
          canPersistPortfolioData: false,
          setDailyReport,
        })
      )
    )
    const finish = await pauseStorageRead()
    unmount()
    await finish()
    expect(setDailyReport.mock.calls).toEqual([])
  })
  it('P3 proactive migration encrypts locally generated data and removes plaintext without an event', async () => {
    const identity = { current: 'me' }
    const { result } = renderHook(harness, { initialProps: { identity, pid: 'me' } })
    await act(async () => {})
    const crypto = await import('../../src/lib/localStorageCrypto.js')
    const reader = vi.spyOn(crypto, 'readPortfolioFieldWithMigration')
    act(() => result.current.setLocalDailyReport(newer))
    let migrations
    await act(async () => {
      migrations = await Promise.all(reader.mock.results.map((result) => result.value))
    })
    expect(migrations).toContainEqual(
      expect.objectContaining({ migrationStatus: 'migrated', value: newer })
    )
    expect(localStorage.getItem(key('me'))).toBeNull()
    expect(localStorage.getItem(key('me') + '.encrypted')).not.toBeNull()
    expect(
      (await readPortfolioFieldWithMigration({ plainKey: key('me'), userIdentity: 'me' })).value
    ).toEqual(newer)
  })
})
